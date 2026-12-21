FROM ghcr.io/ggml-org/whisper.cpp@sha256:9399cb3f6cf80088ffa7accd4b7a055adb830896678065e0b85032591d1a49f5
USER root
ADD --checksum=sha256:dc31aea5b0fb9fefc9b537a65f4113980b2c40798445736a7e6565bc85161e37 https://files.pythonhosted.org/packages/c8/e5/2e668bc1bc6fe22f9006694b5571a2dd2c9b874d6a21d16ee839c8f7f6ea/pypdfium2-5.15.2-py3-none-manylinux_2_17_x86_64.manylinux2014_x86_64.whl /pdf.whl
RUN python3 -m zipfile -e /pdf.whl /opt/pdf && rm /pdf.whl
ENV PYTHONPATH=/opt/pdf HOME=/tmp
COPY media.py /opt/media.py
USER 1000:1000
ENTRYPOINT ["python3","-B","/opt/media.py"]
