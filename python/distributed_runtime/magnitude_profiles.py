"""Exact offline identities for the manual dense LFM2 Q8_0 trial."""

from typing import NamedTuple


class Lfm2Profile(NamedTuple):
    config_sha256: str
    source: str
    revision: str
    manifest_id: str


LFM2_PROFILES = {
    "be036a757295e550098b85e13f6af2735d0fa73b41e1156a40c7d8e8e32a5766": Lfm2Profile(
        "720b43d6ddc2ed25be23eed355aefcf342434a176dedad23dbe0a5e3ac24bbb8",
        "hf://LiquidAI/LFM2.5-350M",
        "9921cd4d82c0e3986887aa4b376f9446729ef8a3",
        "d111daae116c5e4fc2a62492d6e6593005b349dbc1b59cce7be866828b4a8bf4",
    ),
    "f6b981dcb86917fa463f78a362320bd5e2dc45445df147287eedb85e5a30d26a": Lfm2Profile(
        "15d6157fb6df3f8272e2fe90e18f57727ccf02a125c94469198b0f3281510185",
        "hf://LiquidAI/LFM2.5-1.2B-Instruct",
        "b9d816ab510f9a28dca37cb182e9da8b0226e13c",
        "0d5aa66ece49374d2f5e8b1224a7ad3136cc460c36322fa3ff1239ddf90c842e",
    ),
}
