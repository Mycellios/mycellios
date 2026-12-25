# Shared beginnings and short messages

Two ways to reach the first word sooner when the layers of a model are divided
between nodes. A new chat begins with what another one has already read of the
text that many users have in common. And the stages overlap when they read a
short message.

Status: the Python runtime implements both, off by default. The coordinator
does not declare common text yet, so no public request uses the first one.
Measurements are in
[Status and evidence](../../docs/STATUS_AND_EVIDENCE.md#shared-beginnings-and-short-messages-2026-12-24)
and the options in
[Development](../../docs/DEVELOPMENT.md#shared-beginnings-and-short-messages).

## Why

A chat with an agent begins with its instructions and tools, often a thousand
tokens or more. Every new chat reads them again, although they are the same for
everyone who uses that agent. The stages already keep finished chats for their
next turn, but only that chat could use them.

After that, each turn adds little: a message and the marks around it. It fits in
one chunk, so the stages work one after another. With more stages, the wait
grows and nothing is gained.

## A new chat begins with a copy

1. A request declares how many of its first messages are common to many users.
   The root converts that into tokens: the beginning that those messages alone
   and the complete prompt share.
2. The root looks for the retained chat that has read most of that text. A chat
   that is answering at that moment also counts.
3. `BEGIN_FROM` replaces `BEGIN`. It names the other chat and a number of
   tokens. Every stage copies its own rows and passes the frame on, in the same
   order as the rest. No rows cross the network.
4. The new chat reads the rest of its prompt as usual.

The copy takes some milliseconds: about as long as reading one token. It is not
used for fewer than 32 tokens, or when a node of the route does not
[say that it can copy](../sampled-words/spec.md#nodes-with-different-versions). The copied chat keeps its place and can end or
continue at any time.

## What stays exact

The size of a chunk may change the last decimals of a result, and a tie between
two words may then fall differently. So the new chat must get what it would have
computed itself:

- No chunk crosses the end of the common text. A chat that reads that text and
  one that copies it then read the rest in the same chunks.
- The common text is copied whole only from a chat that also stopped there.
  Otherwise the copy ends at the last whole chunk that both have in common.
- A chat that declared no common text is never copied, and neither is one that the
  root has told the nodes to forget. One that somebody stops can still be copied if
  [its conversation is kept](../shared-route/spec.md#an-answer-that-somebody-stops).
- llama.cpp only makes a copy when it next computes. If conversations
  [wait in the RAM](../shared-route/spec.md#conversations-that-wait), another one
  could take the place of the copied one before that. A stage that has them makes
  the copy itself, at once.

## Short messages overlap

When what a turn adds fits in one chunk, the root can divide it into pieces. The
second stage reads the first piece while the root reads the second one. The
pieces have as many tokens in flight as whole chunks would.

With *S* equal stages and pieces that take *t₁, t₂…*, the first word needs the sum
of all the pieces plus *S − 1* times the longest one. Pieces help when a stage
takes about as long per token in small batches as in big ones. That is close to
the CPU stages measured here: with the pinned llama.cpp build, 18 layers of
Qwen3-4B take 25 ms per token in a batch of 7 and 19 ms in one of 27. A GPU
usually gains far more from big batches, so there the pieces should be slower.
That was not measured. The operator decides, and a prompt that needs several
chunks keeps them.

## Privacy

- Only text that is common by declaration is copied, and both chats must have
  declared it. The coordinator makes that declaration. A client cannot.
- Nothing identifies a user, an account or a chat to the owner of a node, as
  required by [node owner privacy](../node-owner-privacy/spec.md).
- A faster first word reveals that somebody has used the same common text during
  the last minutes. It reveals nothing that only one user wrote.
- The rows stay in memory, under the limits of the retained chats.

## What production needs

1. **Deciding what is common.** The coordinator can count in memory, by digest,
   how many different accounts send the same first messages, and declare them
   common from a certain number on. The number is a decision about privacy, and
   it belongs to the owner of the product.
2. **The declaration.** The adapter of a node must turn the coordinator's
   declaration into `X-Common-Messages`, and drop any that a client sends.
3. **The size of the pieces.** The planner has the profile of every stage and
   could choose it. A constant is enough for equal CPU stages.
