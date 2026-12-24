#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
scratch=$(mktemp -d)
export COMPOSE_PROJECT_NAME="muse-media-test-$(openssl rand -hex 5)"
export MUSE_ACCOUNT_FILE="$scratch/account" MUSE_SELLER_FILE="$scratch/seller"
export MUSE_MEDIA_IMAGE="muse-media:$COMPOSE_PROJECT_NAME"
export MUSE_WHISPER_FILE="$scratch/base.bin"
compose() { docker compose -f compose.yaml -f media.yaml "$@"; }
cleanup() {
  compose down -v
  docker image rm "$MUSE_MEDIA_IMAGE" >/dev/null || true
  rm -f "$scratch"/{account,seller,base.bin}
  rmdir "$scratch"
}
trap cleanup EXIT
openssl rand -hex 32 > "$MUSE_ACCOUNT_FILE"
openssl rand -hex 32 > "$MUSE_SELLER_FILE"
curl -fsSL https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin -o "$MUSE_WHISPER_FILE"
echo "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe  $MUSE_WHISPER_FILE" | sha256sum -c -
chmod 444 "$scratch"/*
docker build -t "$MUSE_MEDIA_IMAGE" -f media.Dockerfile .
compose up -d --pull never
for i in {1..20}; do
  if compose exec -T muse-media test -S /run/muse/convert.sock; then break; fi
  sleep 1
done
compose exec -T -e PYTHONPATH=/opt:/opt/pdf muse-media python3 -B - <check-media.py
compose exec -T muse-bridge node --input-type=module <<'JS'
import {request} from "node:http";
import assert from "node:assert/strict";
const req = request({ socketPath:"/run/muse/convert.sock", path:"/wav", method:"POST",
  headers:{"content-length":3}}, res => {assert.equal(res.statusCode,422);res.resume()});
req.end("bad");
JS
