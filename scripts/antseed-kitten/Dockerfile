FROM python:3.12-slim@sha256:d348349087e79cfc52b4a3eda389c62ff9cee8f71f01cafb9e0f4e3e7eb70c14
ENV PYTHONDONTWRITEBYTECODE=1 HF_HUB_OFFLINE=1 HOME=/tmp OMP_NUM_THREADS=2 OPENBLAS_NUM_THREADS=1
RUN pip install --no-cache-dir numpy==2.2.6 onnxruntime==1.23.2 huggingface_hub==0.36.0 phonemizer==3.4.0 espeakng-loader num2words misaki==0.9.4 pyopenjtalk-plus jaconv mojimoji kitten-text-processing && pip install --no-cache-dir --no-deps kittenml==0.9.9
RUN pip install --no-cache-dir fugashi unidic-lite==1.0.8
WORKDIR /app
COPY weights /models
COPY engine.py bridge.py ./
USER 10001:10001
CMD ["python","-u","bridge.py"]
