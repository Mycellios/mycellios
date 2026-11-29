# AntSeed on a paired Desktop

A user in hosted Mycellios can connect AntSeed Desktop by entering a gateway key.
Mycellios discovers an eligible paired Desktop in the current account and Space.
The user chooses a computer only when several eligible computers are online.
The form shows the live catalog after the selected computer validates the key.

## Connection

- Advertise a versioned AntSeed capability on the existing authenticated Desktop
  relay. Older clients do not advertise it. Use the relay's live device ownership
  and membership checks for both discovery and delivery.
- Add a provider-specific operation addressed only to the selected device. Desktop
  validates the key at its fixed loopback AntSeed gateway on port 8379. The
  operation accepts no URL, headers or arbitrary HTTP method. Return only the
  bounded catalog and supported capabilities. Keep key material out of logs,
  run snapshots, generic operation history and catalog responses.
- Persist the credential on the selected Desktop using its OS-backed secret
  storage. Store the connection reference, owning device and catalog metadata
  in hosted Mycellios. Bind replacement and deletion to the same owner and
  device. Re-pairing a different device does not transfer the credential.

## Execution

Reuse the Desktop model execution path for these device-bound connections,
keeping the existing cloud AntSeed connection mode separate. The worker sends
the model and opaque connection reference only. Require an exact eligible
device match at dispatch and after reconnect. Desktop resolves the reference
and calls the fixed loopback gateway. Preserve streamed output, cancellation,
run fencing and AntSeed's own billing. Fail with a specific offline or
authentication error before dispatch when the connection cannot be used.
Never silently switch to another computer or cloud provider.

## Release acceptance

Build and deploy the integrated API, worker and Desktop clients using the
existing release pipelines. With a production account and a paired, updated
Desktop running AntSeed, enter only a fresh local key in the hosted form,
discover real models, then send a Mico turn and correlate its response with the
local gateway request. Verify that an invalid key, an offline device and a
different account cannot use the connection. Confirm that existing direct
AntSeed and local model connections continue to work.
