# Node teams

Several nodes that hold the same model work on one request, and what one of
them has read before is not computed again.

Status: private experiment on CPU. It has no public admission, price or
automatic selection. Measurements are in
[Status and evidence](../../docs/STATUS_AND_EVIDENCE.md#private-node-teams-on-cpu-2026-12-24)
and the commands in [Development](../../docs/DEVELOPMENT.md#private-node-team-probe).

## Why

A layer pipeline runs a model that no node could hold. It does not make one
request faster, because its nodes take turns: while one computes, the others
wait. When each node can hold the whole model, dividing the *tokens* is better
than dividing the layers.

A token attends to itself and to earlier tokens. Two nodes can compute
different tokens at the same time if each one gets the key and value rows of
the earlier tokens before it reaches each block.

## How the work is divided

One node leads. It ends every request with the complete cache.

- **Prompt.** Members take runs of consecutive 64-token units and send the rows
  of a block as soon as they exist. Nobody waits at the end of a wave, so the
  network delay is paid about once per prompt. The rows that arrive tell the
  leader how fast each helper is and what it still has to do. It divides the
  next wave so that everyone finishes together. The end of a prompt, less than a
  unit, is also divided when that is faster.
- **Answer.** An ordinary answer cannot be divided, since each token depends on
  the previous one. Guesses can: a lookup in the conversation or a small model
  proposes the next tokens and every member verifies some of them. On these
  CPUs two tokens cost 1.6 to 2.1 times as much as one, so a node alone gains
  little. A team verifies one guess per member in the time of one token.
- **A wrong guess costs the leader nothing** but the time to make it. The
  leader knows the right token when its own run ends and continues. The helper
  abandons its run at the next block.
- **Choosing how many guesses.** The leader keeps the measured cost of 1 to 7
  tokens for each member, the network delay and how often each source has been
  right. It verifies the number of guesses with the most expected tokens per
  second, which can be none.

## Remembered prompts

Conversations with an agent begin with the same instructions and tools. Their
rows depend only on the model and on that text, so one reading is enough.

- **Every member keeps the prompts that it takes part in.** The rows of a team
  reach all of its members, so any of them can lead the next request.
- **A new prompt begins with what is remembered.** The leader copies the units
  that it has. If a helper remembers more, it sends the rest, block by block,
  while the leader already computes the new text.
- **Units have names.** A name is a digest of the 64 tokens and of everything
  before them. The leader only sends names. A helper that has not read the text
  can at most confirm a guess of it.
- **Names belong to a scope**, such as the chats of one private lab. One scope
  never finds what another one has read. A faster answer would otherwise reveal
  it. On a public route the scope cannot be an account, since a node must not
  learn who asks. It would have to be text that many accounts share, as in
  [shared beginnings](../shared-beginnings/spec.md).
- **Rows stay in memory, under a limit, and never on disk.** The units used
  longest ago make room, the end of a text before its beginning.
- **A slow connection costs little.** The leader sees the pace of the first
  blocks. If the rows would take longer to arrive than to compute, it computes
  them.
- **A helper that lacks the beginning** gets it in portions of 256 tokens while
  the leader goes on alone.

The rows of an answer are not kept. They were computed token by token, with
another rounding, so the next turn of the conversation reads that answer once.

## What stays exact

A prompt gives the same bits as on the leader alone, for any division and
number of threads, on members that run the same CPU kernels. The attention
kernel of the pinned build works on tiles of 64 tokens, and members only take
whole tiles. Below 64 tokens the build uses other kernels, which give the same
bits for any division in parts of 8 or more. Remembered rows are copies of
units computed that way.

Every token of an answer is the greedy choice of the target model. Rounding
can still decide a tie differently than ordinary decoding, as described in
[native quantized stages](../native-quantized-stages/spec.md#exact-speculation).

## Failures

The leader never depends on a helper.

- A closed link, a malformed message or an unexpected size ends the
  collaboration. The leader keeps the rows it certainly has and finishes alone.
- The leader waits for missing rows as long as computing them would take, plus
  half a second. A helper that is only slow gets another chance after ten times
  that wait, or with the next request.
- A prompt goes on alone when the team is slower than the leader's own speed.
- Waves are numbered and only advance. Whatever arrives from an abandoned wave
  is skipped, so nobody has to confirm a cancellation.

## When a team is worth it

| Situation | Better choice |
| --- | --- |
| No node can hold the model | Layer pipeline |
| Several requests waiting | One request per node. A team lowers latency, never total work |
| One request, idle nodes with a complete copy | Team |
| A text that begins like an earlier one | Remembered rows, from the same node or from another |
| Members of very different speed | The slow one adds its share of a prompt, and nothing to an answer |

The rows are the price. Qwen3-4B needs 147 KB per token and Qwen3-14B 164 KB,
in each direction. A helper that reads 25 tokens per second needs about
30 Mbit/s of upload. Verifying one guess per wave needs a similar rate. This
suits a local network or two servers, not a slow home connection.

Remembering 1,000 tokens takes the same 147 or 164 MB of memory. Sending them
pays when the connection carries more tokens per second than the leader
computes: about 60 Mbit/s for a node that reads 50 tokens per second of
Qwen3-4B, and 21 Mbit/s for one that reads 16 of Qwen3-14B.

## What production would need

1. **Transport.** The experiment uses the standard streams of a trusted
   command. Members need the authenticated and encrypted links of the engine.
2. **Planning.** Form a team only with idle nodes that already hold the model,
   the same CPU kernels, a measured link and a similar speed. Dissolve it when
   another request arrives.
3. **Privacy.** Every member learns the prompt. The rules for nodes that run a
   whole model apply to all of them. The coordinator has to set the scope of
   remembered rows, never the request, and to decide how long they live.
4. **Payment and audit.** Prompt rows are reproducible bit for bit, so a node
   can recompute any unit and compare. That check has not been built.
5. **Several requests.** A member serves one request at a time. More than one
   needs a context for each, or the cells of one would depend on the others.
6. **GPU members.** The rows are read and written in host memory. A GPU needs
   its own way to copy them.

## Discarded or not worth it yet

- **Computing every layer together.** Several nodes shared the matrix products
  of each block. The results were the same, but over this network the waits in
  every layer left no measured gain.
- **`kv_unified`.** This official option makes a token alone and one in a run
  round the same way. It made ordinary decoding 32 to 43 % slower with a long
  context, so it stays off.
- **Letting the helper make the guesses.** It would save the leader that work.
  The estimate for the measured machines was about 5 %, so it was not built.
- **Rows in Q8.** They take 47 % less memory and traffic. On one VM with
  Qwen3-4B, prompts were 28 % slower and each new token took a third longer.
- **Compressing rows without loss.** Half of each value is noise. A fast coder
  would save about 14 %.
- **Using the small model's confidence.** It predicts well which guesses are
  right. Replaying four recorded answers of Qwen3-4B and 14B, it was no better
  than their usual rate of success: up to 1 % more speed for teams of two to
  four with 14B, and 2.5 % at best with 4B.

## Verification

`python/tests/test_llama_cpp_team.py` runs real members over a small integer
model behind the llama.cpp C API, where any missing or misplaced row changes
the result. It covers teams of two to four, wrong guesses, interruptions at any
block, a helper that dies and one that is slow, and members that remember
different parts of a prompt. The optional physical test needs the pinned build
and a GGUF file.
