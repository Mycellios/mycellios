#!/usr/bin/env python3
"""Publish a short Supabase S3 session for the hosted-assets bucket only."""

import datetime
import json
import os
from pathlib import Path
import subprocess
import secrets

API = "mycellios-agent-api-20261024"
STORAGE = "supabase-mycellios-prod-storage"
DATA = Path("/srv/data/mycellios/root/srv/nc-prod-data/docker/volumes/mycellios-agent-data-20261024/_data")
CREDENTIALS = DATA / ".hosted-assets-credentials"
TOKEN = CREDENTIALS / "session.jwt"

SIGNER = """
const {createHmac} = require('node:crypto');
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const now = Math.floor(Date.now() / 1000);
const expiration = now + 7 * 86400;
const body = encode({alg:'HS256',typ:'JWT'}) + '.' + encode({
  role:'mycellios_hosted_assets', sub:'8364da67-e375-4d3d-9fe6-1200ff813e43', iat:now, exp:expiration,
});
if (!process.env.PGRST_JWT_SECRET) process.exit(1);
const sessionToken = body + '.' + createHmac('sha256',process.env.PGRST_JWT_SECRET).update(body).digest('base64url');
process.stdout.write(JSON.stringify({sessionToken,expiration}));
"""

PROBE = """
const {randomUUID} = require('node:crypto');
const {readFileSync} = require('node:fs');
const s3 = require('@aws-sdk/client-s3');
const {sessionToken} = JSON.parse(readFileSync(0,'utf8'));
const env = process.env;
const prefix = 'HOSTED_WEB_ASSET_OBJECT_STORAGE_';
const Bucket = env[prefix + 'BUCKET'];
const Key = 'artifacts/probe/' + randomUUID();
const Body = Buffer.from('hosted assets credential rotation');
const options = () => ({abortSignal:AbortSignal.timeout(8000)});
(async () => {
  if (Bucket !== 'mycellios-hosted-assets') throw Error('UnexpectedBucket');
  const client = new s3.S3Client({
    region:env[prefix+'REGION'] || 'us-east-1',endpoint:env[prefix+'ENDPOINT'],
    forcePathStyle:env[prefix+'PATH_STYLE'] === 'true',maxAttempts:1,
    credentials:{
      accessKeyId:env[prefix+'ACCESS_KEY_ID'],secretAccessKey:env[prefix+'SECRET_ACCESS_KEY'],sessionToken,
    },
    requestChecksumCalculation:'WHEN_REQUIRED',responseChecksumValidation:'WHEN_REQUIRED',
  });
  await client.send(new s3.PutObjectCommand({Bucket,Key,Body,ContentLength:Body.length}),options());
  try {
    const stored = await client.send(new s3.GetObjectCommand({Bucket,Key}),options());
    if (!Buffer.from(await stored.Body.transformToByteArray()).equals(Body)) throw Error('IntegrityMismatch');
  } finally {
    const deleted = await client.send(new s3.DeleteObjectsCommand({Bucket,Delete:{Objects:[{Key}]}}),options());
    if (deleted.Errors?.length) throw Error('ProbeDeleteFailed');
  }
})().catch(() => { console.error('Scoped S3 rotation probe failed'); process.exitCode = 1; });
"""


def rotate():
    mount = subprocess.check_output(
        ["docker", "inspect", "--format", "{{range .Mounts}}{{if eq .Destination \"/data\"}}{{.Source}}{{end}}{{end}}", API],
        text=True, timeout=10,
    ).strip()
    if Path(mount) != DATA or DATA.resolve(strict=True) != DATA:
        raise RuntimeError("Unexpected Agent data mount")
    account = subprocess.check_output(
        ["docker", "exec", API, "id", "-g"], text=True, timeout=10,
    ).strip()
    group = int(account)
    if group <= 0:
        raise RuntimeError("Agent must run without root group")

    CREDENTIALS.mkdir(mode=0o750, exist_ok=True)
    directory_fd = os.open(CREDENTIALS, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        if os.fstat(directory_fd).st_uid != 0:
            raise RuntimeError("Unsafe credential directory")
        os.fchown(directory_fd, 0, group)
        os.fchmod(directory_fd, 0o750)

        payload = subprocess.check_output(
            ["docker", "exec", STORAGE, "node", "-e", SIGNER], timeout=15,
        )
        session = json.loads(payload)
        token = session["sessionToken"]
        if len(token) > 4096 or not token.isascii() or len(token.split(".")) != 3:
            raise RuntimeError("Invalid scoped token")

        subprocess.run(
            ["docker", "exec", "-i", API, "node", "-e", PROBE],
            input=payload, timeout=35, check=True,
        )
        staging = ".session-" + secrets.token_hex(16)
        fd = os.open(staging, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o640, dir_fd=directory_fd)
        try:
            with os.fdopen(fd, "w") as output:
                os.fchown(output.fileno(), 0, group)
                os.fchmod(output.fileno(), 0o640)
                output.write(token + "\n")
                output.flush()
                os.fsync(output.fileno())
            os.replace(staging, TOKEN.name, src_dir_fd=directory_fd, dst_dir_fd=directory_fd)
            os.fsync(directory_fd)
        finally:
            try:
                os.unlink(staging, dir_fd=directory_fd)
            except FileNotFoundError:
                pass
    finally:
        os.close(directory_fd)

    expiration = datetime.datetime.fromtimestamp(session["expiration"], datetime.timezone.utc)
    print(f"Hosted assets session renewed and probed, expires {expiration.isoformat()}")


if __name__ == "__main__":
    rotate()
