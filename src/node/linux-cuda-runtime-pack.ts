import { rm } from "node:fs/promises";
import { join } from "node:path";

// The sealed CPU base has no RECORD. Remove its Torch files only in the isolated copy.
export async function removeCopiedLinuxCpuTorch(staging: string): Promise<void> {
  const site = join(staging, "lib", "python3.12", "site-packages");
  for (const name of ["torch", "torchgen", "functorch", "torch-2.13.0+cpu.dist-info"]) {
    await rm(join(site, name), { recursive: true, force: true });
  }
}

// Linux x64, CPython 3.12. Generated from the reviewed pip --dry-run --report
// for torch 2.13.0+cu126 against the sealed CPU runtime. Verify sizes and hashes
// against the PyTorch wheel index and PyPI before regenerating. No online resolution
// during installation. Enable per machine only after checking physical capacity.
function wheel(label: string, url: string, sha256: string, sizeBytes: number) {
  return { label, url: `${url}#sha256=${sha256}`, sha256, sizeBytes };
}

export const LINUX_CUDA_PACK = {
  id: "linux-x64-py312-torch213-cu126-v1",
  backend: "cuda",
  platform: "linux",
  arch: "x64",
  strategy: "pinned-download",
  launchDevice: "cuda",
  torchVersion: "2.13.0+cu126",
  // The CUDA wheel and its NVIDIA libraries are about 3.5 GiB compressed; keep room
  // for the cache, the extracted copy and rollback, as on Windows.
  minimumFreeBytes: 10 * 1024 ** 3,
  installGroups: [
    [
      wheel("cuda-pathfinder", "https://files.pythonhosted.org/packages/57/a1/f429c98a636585afdbfdbcc54b60572b5f355326e2e4d4137640d4fa8bb3/cuda_pathfinder-1.10.2-py3-none-any.whl", "8852df4715c81592b3eda8aa51dc5c1303116507eda5f4e0250305628ae8c8af", 65121),
      wheel("nvidia-nvjitlink-cu12", "https://files.pythonhosted.org/packages/9d/d7/c5383e47c7e9bf1c99d5bd2a8c935af2b6d705ad831a7ec5c97db4d82f4f/nvidia_nvjitlink_cu12-12.6.85-py3-none-manylinux2010_x86_64.manylinux_2_12_x86_64.whl", "eedc36df9e88b682efe4309aa16b5b4e78c2407eac59e8c10a6a47535164369a", 19744971),
      wheel("nvidia-cuda-runtime-cu12", "https://files.pythonhosted.org/packages/e1/23/e717c5ac26d26cf39a27fbc076240fad2e3b817e5889d671b67f4f9f49c5/nvidia_cuda_runtime_cu12-12.6.77-py3-none-manylinux2014_x86_64.manylinux_2_17_x86_64.whl", "ba3b56a4f896141e25e19ab287cd71e52a6a0f4b29d0d31609f60e3b4d5219b7", 897690),
      wheel("nvidia-cuda-nvrtc-cu12", "https://files.pythonhosted.org/packages/f5/31/ffb400c5ae99daf09687aa6c42831c5d824f71c4851363ed2a4a1ac52bab/nvidia_cuda_nvrtc_cu12-12.6.85-py3-none-manylinux2010_x86_64.manylinux_2_12_x86_64.whl", "800927308ccc5dd6246d3f61f7fcef2ed7ec4e59e199090d360d3293f78bd5a2", 23649944),
      wheel("nvidia-cuda-cupti-cu12", "https://files.pythonhosted.org/packages/49/60/7b6497946d74bcf1de852a21824d63baad12cd417db4195fc1bfe59db953/nvidia_cuda_cupti_cu12-12.6.80-py3-none-manylinux2014_x86_64.manylinux_2_17_x86_64.whl", "6768bad6cab4f19e8292125e5f1ac8aa7d1718704012a0e3272a6f61c4bce132", 8917980),
      wheel("nvidia-nvtx-cu12", "https://files.pythonhosted.org/packages/56/9a/fff8376f8e3d084cd1530e1ef7b879bb7d6d265620c95c1b322725c694f4/nvidia_nvtx_cu12-12.6.77-py3-none-manylinux2014_x86_64.manylinux_2_17_x86_64.whl", "b90bed3df379fa79afbd21be8e04a0314336b8ae16768b58f2d34cb1d04cd7d2", 89276),
      wheel("nvidia-cublas-cu12", "https://files.pythonhosted.org/packages/af/eb/ff4b8c503fa1f1796679dce648854d58751982426e4e4b37d6fce49d259c/nvidia_cublas_cu12-12.6.4.1-py3-none-manylinux2014_x86_64.manylinux_2_17_x86_64.whl", "08ed2686e9875d01b58e3cb379c6896df8e76c75e0d4a7f7dace3d7b6d9ef8eb", 393138322),
      wheel("nvidia-curand-cu12", "https://files.pythonhosted.org/packages/73/1b/44a01c4e70933637c93e6e1a8063d1e998b50213a6b65ac5a9169c47e98e/nvidia_curand_cu12-10.3.7.77-py3-none-manylinux2014_x86_64.manylinux_2_17_x86_64.whl", "a42cd1344297f70b9e39a1e4f467a4e1c10f1da54ff7a85c12197f6c652c8bdf", 56279010),
      wheel("nvidia-cufile-cu12", "https://files.pythonhosted.org/packages/b2/66/cc9876340ac68ae71b15c743ddb13f8b30d5244af344ec8322b449e35426/nvidia_cufile_cu12-1.11.1.6-py3-none-manylinux2014_x86_64.manylinux_2_17_x86_64.whl", "cc23469d1c7e52ce6c1d55253273d32c565dd22068647f3aa59b3c6b005bf159", 1142103),
      wheel("nvidia-nccl-cu12", "https://files.pythonhosted.org/packages/31/5a/cac7d231f322b66caa16fd4b136ebc8e4b18b2805811c2d58dc47210cdea/nvidia_nccl_cu12-2.29.3-py3-none-manylinux_2_18_x86_64.whl", "35ad42e7d5d722a83c36a3a478e281c20a5646383deaf1b9ed1a9ab7d61bed53", 289760316),
      wheel("nvidia-cusparselt-cu12", "https://files.pythonhosted.org/packages/56/79/12978b96bd44274fe38b5dde5cfb660b1d114f70a65ef962bcbbed99b549/nvidia_cusparselt_cu12-0.7.1-py3-none-manylinux2014_x86_64.whl", "f1bb701d6b930d5a7cea44c19ceb973311500847f81b634d802b7b539dc55623", 287193691),
      wheel("triton", "https://files.pythonhosted.org/packages/c4/6f/fb96d15db6f36d6eae4cafb998c2e0353bf59d7c4ea1662d7497f269134a/triton-3.7.1-cp312-cp312-manylinux_2_27_x86_64.manylinux_2_28_x86_64.whl", "7e40869937a68206ec70d7f25bb7ec6433cb083f9135e1f36dbd318dc449a728", 197719725),
    ],
    [
      wheel("cuda-bindings", "https://files.pythonhosted.org/packages/ad/b1/b7419d88a8de1ea9c0ff112b82ad58171614b19fc8304e81e53e2a34a364/cuda_bindings-12.9.11-cp312-cp312-manylinux_2_24_x86_64.manylinux_2_28_x86_64.whl", "81c2cca411b119d80c0e820bf4436dadd45c322ee8a01406de82e0d9dc3c9c03", 6064421),
      wheel("nvidia-cufft-cu12", "https://files.pythonhosted.org/packages/8f/16/73727675941ab8e6ffd86ca3a4b7b47065edcca7a997920b831f8147c99d/nvidia_cufft_cu12-11.3.0.4-py3-none-manylinux2014_x86_64.manylinux_2_17_x86_64.whl", "ccba62eb9cef5559abd5e0d54ceed2d9934030f51163df018532142a8ec533e5", 200221632),
      wheel("nvidia-cusparse-cu12", "https://files.pythonhosted.org/packages/06/1e/b8b7c2f4099a37b96af5c9bb158632ea9e5d9d27d7391d7eb8fc45236674/nvidia_cusparse_cu12-12.5.4.2-py3-none-manylinux2014_x86_64.manylinux_2_17_x86_64.whl", "7556d9eca156e18184b94947ade0fba5bb47d69cec46bf8660fd2c71a4b48b73", 216561367),
      wheel("nvidia-cudnn-cu12", "https://files.pythonhosted.org/packages/ba/51/e123d997aa098c61d029f76663dedbfb9bc8dcf8c60cbd6adbe42f76d049/nvidia_cudnn_cu12-9.10.2.21-py3-none-manylinux_2_27_x86_64.whl", "949452be657fa16687d0930933f032835951ef0892b37d2d53824d1a84dc97a8", 706758467),
      wheel("nvidia-nvshmem-cu12", "https://files.pythonhosted.org/packages/b5/09/6ea3ea725f82e1e76684f0708bbedd871fc96da89945adeba65c3835a64c/nvidia_nvshmem_cu12-3.4.5-py3-none-manylinux2014_x86_64.manylinux_2_17_x86_64.whl", "042f2500f24c021db8a06c5eec2539027d57460e1c1a762055a6554f72c369bd", 139103095),
    ],
    [
      wheel("nvidia-cusolver-cu12", "https://files.pythonhosted.org/packages/f0/6e/c2cf12c9ff8b872e92b4a5740701e51ff17689c4d726fca91875b07f655d/nvidia_cusolver_cu12-11.7.1.2-py3-none-manylinux2014_x86_64.manylinux_2_17_x86_64.whl", "e9e49843a7707e42022babb9bcfa33c29857a93b88020c4e4434656a655b698c", 158229790),
    ],
    [
      wheel("cuda-toolkit", "https://files.pythonhosted.org/packages/ad/88/2dbc37975fffb874418b14380418a1b99cb36f2101fd1d08c54e06ee8c95/cuda_toolkit-12.6.3-py2.py3-none-any.whl", "79d8605baeb6c2f695761e0efb54bc62dbc3c9e32eb0742df7669c07befaa8f7", 2288),
    ],
    [
      wheel("torch", "https://download-r2.pytorch.org/whl/cu126/torch-2.13.0%2Bcu126-cp312-cp312-manylinux_2_28_x86_64.whl", "8695f3c6b7966d44560275b90c5c28e5091ba33ddbb1ab33b2173782ca1e9145", 843744582),
    ],
  ],
} as const;
