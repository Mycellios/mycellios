#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
scratch=$(mktemp -d)
export MUSE_SELLER_FILE="$scratch/seller" MUSE_ACCOUNT_FILE="$scratch/account"
export COMPOSE_PROJECT_NAME="muse-check-$(openssl rand -hex 6)"
cleanup_muse_check() {
  docker compose down
  rm -f "$MUSE_SELLER_FILE" "$MUSE_ACCOUNT_FILE"
  rmdir "$scratch"
}
trap cleanup_muse_check EXIT
openssl rand -hex 32 > "$MUSE_SELLER_FILE"
openssl rand -hex 32 > "$MUSE_ACCOUNT_FILE"
# Disposable keys inside a private temporary directory.
chmod 444 "$MUSE_SELLER_FILE" "$MUSE_ACCOUNT_FILE"
docker compose up -d
docker compose exec -T muse-bridge node --input-type=module <<'JS'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
const url = "http://muse-ingress:8080/v1/chat/completions";
let response;
for (let i = 0; i < 30 && !response; ++i) {
  response = await fetch(url, { method: "POST" }).catch(() => null);
  if (!response) await setTimeout(100);
}
assert.equal(response?.status, 401);
const key = readFileSync("/run/secrets/seller", "utf8").trim();
const refused = await fetch(url, { method: "POST", headers: {
  authorization: "Bearer " + key, "content-type": "application/json",
}, body: JSON.stringify({ model: "other", messages: [] }) });
assert.equal(refused.status, 400);
assert.equal(process.getuid(), 1000);
console.log("Private listener, authentication and model filter OK");
JS
