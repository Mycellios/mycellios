"""One SSH request, one placement-bound signature. No node or compute admission."""

import base64
import ctypes
import errno
import hashlib
import hmac
import json
import os
import re
import resource
import signal
import stat
import subprocess
import sys
from contextlib import ExitStack

IDENTITY = ("group", "instance", "machine", "gpu")
ACCOUNT = 61328
STORE = "mycellios-pair"
FILE = "identity.p8"
UUID = r"[a-fA-F0-9]{8}(?:-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}"
LIMITS = {
    resource.RLIMIT_CORE: 0,
    resource.RLIMIT_NPROC: 1,
    resource.RLIMIT_AS: 256 * 1024**2,
    resource.RLIMIT_CPU: 5,
    resource.RLIMIT_FSIZE: 4096,
    resource.RLIMIT_NOFILE: 32,
}


def require(ok):
    if not ok:
        raise ValueError("rejected")


def canonical(value):
    return json.dumps(value, ensure_ascii=True, sort_keys=True, separators=(",", ":")).encode("ascii")


def encode(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def decode(value):
    require(re.fullmatch(r"[a-zA-Z0-9_-]{43}", value))
    data = base64.urlsafe_b64decode(value + "=")
    require(len(data) == 32 and encode(data) == value)
    return data


def unique(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs))
    return result


def parse(raw):
    require(len(raw) <= 2048)
    row = json.loads(raw.decode("ascii"), object_pairs_hook=unique)
    require(type(row) is dict and all(type(v) is str for v in row.values()))
    require(row.get("mode") in ("probe", "prepare", "prove"))
    fields = {*IDENTITY, "mode", "nonce"}
    if row["mode"] != "probe":
        fields.add("wrapKey")
        # A group authorization keeps its own key, apart from individual pairing.
        if "grant" in row:
            fields.add("grant")
    require(row.keys() == fields)
    for field in IDENTITY:
        require(re.fullmatch(("GPU-" if field == "gpu" else "") + UUID, row[field]))
    decode(row["nonce"])
    if "grant" in row:
        require(re.fullmatch(UUID, row["grant"]))
    if "wrapKey" in row:
        decode(row["wrapKey"])
    return row


def check_placement(row, env, membership, gpu):
    for field, name in zip(IDENTITY, ("CONTAINER_GROUP", "INSTANCE", "MACHINE")):
        require(env.get("SALAD_" + name + "_ID") == row[field])
    # Hybrid Linux hosts report v1 controllers alongside their unified v2
    # entry. Every hierarchy must identify the same Salad placement.
    expected = "/default/" + row["group"]
    hierarchies = set()
    controllers = set()
    for line in membership.removesuffix("\n").split("\n"):
        hierarchy, names, path = line.split(":", 2)
        require(path == expected and hierarchy not in hierarchies)
        hierarchies.add(hierarchy)
        if hierarchy == "0":
            require(names == "")
            continue
        require(re.fullmatch(r"[1-9][0-9]*", hierarchy))
        for name in names.split(","):
            require(re.fullmatch(r"(?:name=)?[a-zA-Z0-9_.-]+", name) and name not in controllers)
            controllers.add(name)
    require("0" in hierarchies)
    require(gpu.splitlines() == [row["gpu"]])


def inventory_timeout(*_):
    raise TimeoutError("inventory")


def read_membership(path):
    with open(path, encoding="ascii", newline="") as stream:
        membership = stream.read(4097)
    require(len(membership) <= 4096)
    return membership


def observe(row):
    membership = read_membership("/proc/self/cgroup")
    first, _, rest = membership.partition("\n")
    # This standalone systemd hierarchy has no resource controllers. Ignore
    # it only when PID 1 confirms the entire two-line placement verbatim.
    if re.fullmatch(r"[1-9][0-9]*:name=systemd:/", first) and rest == f"0::/default/{row['group']}\n":
        require(read_membership("/proc/1/cgroup") == membership)
        membership = rest
    # Only this fixed local inventory command runs before confinement.
    with subprocess.Popen(
        ["/usr/bin/nvidia-smi", "--query-gpu=uuid", "--format=csv,noheader"],
        stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        env={"LC_ALL": "C"}, cwd="/",
    ) as proc:
        try:
            signal.signal(signal.SIGALRM, inventory_timeout)
            remaining = signal.alarm(6)
            output = proc.stdout.read(128)
            require(len(output) < 128 and proc.wait(timeout=6) == 0)
        finally:
            if proc.poll() is None:
                proc.kill()
            signal.signal(signal.SIGALRM, signal.SIG_DFL)
            signal.alarm(max(1, remaining - 6))
    check_placement(row, os.environ, membership, output.decode("ascii"))


def directory(stack, parent, name, create=False, owner=0):
    created = False
    if create:
        try:
            os.mkdir(name, 0o700, dir_fd=parent)
            created = True
        except FileExistsError:
            pass
    fd = os.open(name, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent)
    stack.callback(os.close, fd)
    if created and owner:
        os.fchown(fd, owner, owner)
    info = os.fstat(fd)
    require(info.st_uid == info.st_gid == owner)
    if name in ("/", "var", "lib"):
        require(not info.st_mode & 0o022)
    else:
        require(stat.S_IMODE(info.st_mode) == 0o700)
    return fd


def binding(row):
    return canonical({key: row[key] for key in (*IDENTITY, "grant") if key in row})


def storage(stack, row):
    fd = None
    for component in ("/", "var", "lib"):
        fd = directory(stack, fd, component)
    create = row["mode"] == "prepare"
    fd = directory(stack, fd, STORE, create)
    # The UID can only traverse the selected directory via the inherited fd.
    return directory(stack, fd, hashlib.sha256(binding(row)).hexdigest(), create, ACCOUNT)


def status():
    with open("/proc/self/status", encoding="ascii") as stream:
        return dict(line.rstrip("\n").split(":\t", 1) for line in stream if ":\t" in line)


def filter_syscalls():
    # Default EPERM also excludes future clone/exec/socket variants and io_uring.
    lib = ctypes.CDLL("libseccomp.so.2")
    ptr, uint, integer = ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int
    lib.seccomp_init.argtypes = [uint]
    lib.seccomp_init.restype = ptr
    lib.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    lib.seccomp_rule_add.argtypes = [ptr, uint, integer, uint]
    lib.seccomp_load.argtypes = [ptr]
    lib.seccomp_release.argtypes = [ptr]
    lib.seccomp_release.restype = None
    context = lib.seccomp_init(0x00050000 | errno.EPERM)
    require(context)
    try:
        for name in """
            read write close openat fstat newfstatat statx lseek getdents64
            readlink readlinkat fcntl ioctl fsync getrandom getpid gettid
            getuid geteuid getgid getegid getgroups getresuid getresgid
            brk mmap mprotect munmap mremap madvise futex sched_getaffinity
            clock_gettime gettimeofday rt_sigaction rt_sigprocmask rt_sigreturn
            sigaltstack prlimit64 exit exit_group
        """.split():
            number = lib.seccomp_syscall_resolve_name(name.encode("ascii"))
            if number >= 0:
                require(lib.seccomp_rule_add(context, 0x7FFF0000, number, 0) == 0)
        require(lib.seccomp_load(context) == 0)
    finally:
        lib.seccomp_release(context)


def confine():
    cpu = {min(os.sched_getaffinity(0))}
    os.sched_setaffinity(0, cpu)
    for kind, value in LIMITS.items():
        resource.setrlimit(kind, (value, value))
    libc = ctypes.CDLL(None)
    require(libc.prctl(38, 1, 0, 0, 0) == 0)  # PR_SET_NO_NEW_PRIVS
    before = int(status()["Seccomp_filters"])
    filter_syscalls()
    info = status()
    require(info["NoNewPrivs"] == "1" and info["Seccomp"] == "2")
    require(int(info["Seccomp_filters"]) > before and info["Threads"] == "1")
    require(all(int(info[key], 16) == 0 for key in ("CapEff", "CapPrm", "CapAmb")))
    require(os.sched_getaffinity(0) == cpu)
    require(all(resource.getrlimit(k) == (v, v) for k, v in LIMITS.items()))
    try:
        os.sched_setaffinity(0, cpu)
    except PermissionError as exc:
        require(exc.errno == errno.EPERM)
    else:
        raise ValueError("unconfined")


def key_file(fd, payload=None):
    flags = os.O_RDONLY if payload is None else os.O_WRONLY | os.O_CREAT | os.O_EXCL
    handle = os.open(FILE, flags | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOCTTY, 0o600, dir_fd=fd)
    try:
        info = os.fstat(handle)
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
        require((info.st_uid, info.st_gid) == (os.geteuid(), os.getegid()))
        require(stat.S_IMODE(info.st_mode) == 0o600)
        if payload is None:
            require(0 < info.st_size <= 4096)
            data = os.read(handle, 4097)
            require(len(data) == info.st_size)
            return data
        require(0 < len(payload) <= 4096 and os.write(handle, payload) == len(payload))
        os.fsync(handle)
        os.fsync(fd)
    finally:
        os.close(handle)


def respond(row, fd):
    from cryptography.hazmat.primitives import serialization as ser
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

    result = {k: row[k] for k in (*IDENTITY, "mode", "nonce")}
    if row["mode"] == "probe":
        key = Ed25519PrivateKey.generate()
    else:
        password = hmac.digest(decode(row["wrapKey"]), b"salad-pair-v1\0" + binding(row), "sha256")
        if row["mode"] == "prepare":
            generated = Ed25519PrivateKey.generate()
            key_file(fd, generated.private_bytes(
                ser.Encoding.DER, ser.PrivateFormat.PKCS8, ser.BestAvailableEncryption(password)
            ))
        key = ser.load_der_private_key(key_file(fd), password)
        require(isinstance(key, Ed25519PrivateKey))
        if row["mode"] == "prepare":
            raw = (ser.Encoding.Raw, ser.PublicFormat.Raw)
            require(key.public_key().public_bytes(*raw) == generated.public_key().public_bytes(*raw))
    public = key.public_key()
    result["publicKey"] = encode(public.public_bytes(ser.Encoding.DER, ser.PublicFormat.SubjectPublicKeyInfo))
    message = canonical(result)
    signature = key.sign(message)
    public.verify(signature, message)
    result["signature"] = encode(signature)
    return canonical(result)


def main():
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    signal.signal(signal.SIGALRM, signal.SIG_DFL)
    signal.alarm(20)
    require(len(sys.argv) == 1 and sys.flags.isolated and sys.dont_write_bytecode)
    require(os.geteuid() == 0 and sys.platform == "linux")
    for name in os.listdir("/proc/self/fd"):
        if int(name) > 2:
            try:
                os.close(int(name))
            except OSError as exc:
                require(exc.errno == errno.EBADF)
    os.umask(0o077)
    os.chdir("/")
    row = parse(sys.stdin.buffer.read(2049))
    observe(row)
    os.environ.clear()
    with ExitStack() as stack:
        fd = None if row["mode"] == "probe" else storage(stack, row)
        os.setgroups([])
        os.setresgid(ACCOUNT, ACCOUNT, ACCOUNT)
        os.setresuid(ACCOUNT, ACCOUNT, ACCOUNT)
        require(os.getresuid() == os.getresgid() == (ACCOUNT,) * 3 and not os.getgroups())
        # Load the pinned backend after dropping root, before restricting the loader.
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
        from cryptography.hazmat.primitives import serialization

        require(hasattr(serialization, "BestAvailableEncryption") and Ed25519PrivateKey is not None)
        confine()
        return respond(row, fd)


if __name__ == "__main__":
    try:
        output = main() + b"\n"
        require(os.write(1, output) == len(output))
    except BaseException:
        try:
            os.write(2, b"salad_pair_failed\n")
        finally:
            os._exit(1)
    os._exit(0)
