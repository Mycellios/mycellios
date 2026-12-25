# Many chats on one route

When the layers of a model are divided between nodes, every chat uses the same
ones, and a long text keeps each of them busy for a while. These rules let the
other chats go on meanwhile, and end the texts themselves sooner.

Status: the Python runtime implements them. They need no option and no new
message between the nodes. They apply to the CPU stages of the pinned llama.cpp
build that hold several requests, and to the root when it reads one chunk at a
time. A node with the complete model shares its time in a
[similar way](#one-node-with-the-complete-model). Measurements are in
[Status and evidence](../../docs/STATUS_AND_EVIDENCE.md#many-chats-on-one-route-2026-12-24).

## Why

A prompt crosses the nodes in chunks. With Qwen3-4B in four CPU stages of one
thread, a stage takes about a second for a chunk of 64 tokens and 30 ms for a
word. In the order of arrival, each word of a chat waits behind a chunk of
somebody else's text in every stage. A word that takes 0.13 s alone took 2.6 s,
and 7.5 s with chunks of 256 tokens.

Smaller chunks would shorten that wait and slow every text down. Now the size of
a chunk hardly matters to the other chats.

## A long text gives way

llama.cpp computes a chunk one operation after another. After each slow one, the
stage looks at what has arrived, runs the most urgent thing and goes on where it
was. From the most to the least urgent:

1. The words of the chats that are writing, up to 17 tokens in a verification
   wave, and orders such as the end of a request.
2. A message of up to 64 tokens, or the last ones of a longer prompt.
3. The rest of a long text.

A message that runs in a pause of a text gives way to the words in turn. The
frames of a request keep their order, and a chat that copies the text being read
waits for it.

The root does the same with the answers of the route. It also begins the
requests that arrive meanwhile, so a new message does not wait for the chunk
either.

Each stage decides alone. A stage of an older version, or one that cannot stop,
serves its frames in the order of arrival, and the route still works.

## Every prompt has its share of the time

Between two words of a chat a route usually has time for the prompts. With as many
chats writing as nodes it has none, because there is always another word to
compute. A prompt would then advance one operation for each word, so it also has a
share of the time of each node:

- A message goes on after every word, for as long as that word took. It is short,
  and somebody waits for its answer.
- A long text does the same after a word of each of the other chats, so all of
  them advance at the same pace.

The root also sends the next chunk of a prompt after a word of each chat, although
it always has answers to serve.

## One text after another

Several texts that take turns all end late, as if each one were as long as all
of them. The root now sends them one after another. The shortest goes first, but
nobody lets more tokens pass than its own prompt has, so short texts cannot put
off a long one forever. What fits in one chunk does not wait.

## The chunks on the way follow the distance

One chunk for each stage is enough while the stages are close to each other. The
farther they are, the more chunks are on the way between them, and with too few
the stages wait. Besides, a TCP connection that has been silent for a moment
starts slowly again, so its next chunk needs several trips.

The first chunks of a text that finds the route empty show how many it takes.
They come back one behind another at the pace of the slowest stage, *t*, and the
first one tells how long a complete trip is, *T*. From then on the root keeps
*1.5 · T / t* chunks on the way. The half more covers how much the times vary. It
never sends fewer than the configured chunks nor more than four times as many,
and the limit of bytes for each request still holds.

The window belongs to all the texts together. A route with one configured chunk
keeps waiting for the answer to each one.

Both the order of the texts and their common window need nodes that work on several
requests at once, which each one [says when it connects](../sampled-words/spec.md#nodes-with-different-versions).
One that ends a request before it begins the next would keep the chunks of a second
text, and they could fill the window for ever. With such a node, or with one of an
older version, each text has a window of its own, as before.

## Each text has its own chunks

A model with experts reads faster in large chunks, because a node then uses each
expert for more tokens at once. But no node begins before the one ahead of it ends
the first chunk, so the best size depends on the text and on the nodes. With
Qwen3-30B-A3B in two CPU stages, the best one was 256 for a text of 3,500 tokens,
and 64 or 128 for one of 300.

The root chooses between the configured size and the largest one that the stages
accept. Each chunk costs a stage as much as *c* more tokens, so a text of *N*
tokens in a route of *S* stages has chunks of about *√(c · N / (S - 1))*. In the
measurements, *c* is 35. The size is always a multiple of the configured one, which
is 64 in an automatic route: llama.cpp computes the attention in blocks of 64
tokens, and with chunks of 200 each token took longer than with 192.

- A message in pieces and a common beginning keep their own sizes.
- An automatic route accepts up to 256 tokens for a model with experts, or as many
  as its slowest link sends in 0.2 s. The words of the other chats wait behind a
  chunk that is being sent. Dense models gain half as much and keep the configured
  size, since a node from before this version would not accept the option.
- With the complete model on one node nobody waits for the first chunk, so all of
  them have the largest size.

## One node with the complete model

A node that holds the complete model used to serve one chat at a time. The second
one waited for the end of the whole answer to the first. Now up to
`--max-active-sequences` of them go by turns, with the same order: one word for
each chat that writes, a message before the rest of a long text, and one text
after another.

It never has an idle moment between two words, so its prompts always take
[their share of the time](#every-prompt-has-its-share-of-the-time).

The node computes the same as before in the same total time. Two chats that write
at once share its speed, and nobody waits for somebody else's whole answer.

It also keeps the last conversations, as a route already did. The next message of
a chat brings the whole conversation again, and the node reads only what is new.
A conversation ends when nobody goes on with it for some minutes, or when a later
one needs its place. Only requests with the same session find it.

Both need llama.cpp, which reserves the memory of every place when it starts. An
automatic route keeps conversations only if the operator gives places for them in
`runtime.llamaCppRetainedSessions`, or [tokens](#conversations-that-wait). With the
complete model on one node, a root from before this version does not start with
them.

With a GPU, a chunk of a text cannot stop, so the words go between two chunks.
Other executors still serve one chat at a time and keep none.

## An answer that somebody stops

Who stops an answer often writes another message at once. A route used to forget
the whole chat when that happened, and all its nodes had to read it again. Now a
stopped answer leaves the chat as a complete one does:

- The root sends nothing more for it and waits for the replies to what is on the
  way. Then it keeps the tokens that every node has confirmed. If the answer had
  not begun, that is the part of the text that they have read.
- A message of the same chat that arrives meanwhile waits for those replies.
  Otherwise it would find the chat busy and read all of it. This also holds for a
  node with the complete model.
- If that message arrives before the stop, it does read all of it. Then its
  conversation takes the place of the stopped one.
- The coordinator sends the next message to the nodes that were writing. It does
  not take note of them if they had not written a word yet, because they may be the
  reason to stop.

A chat needs a session and a place for its conversation. Without them, the nodes
forget it at once and nobody waits, as before. They also forget it if a tree of
guesses is on its way. There is no new message between the nodes, so only the root
has to be up to date.

## Conversations that wait

A kept conversation has a place of its own in every node. That place is as large
as the longest request, and a stage has four at most. So up to three chats can
wait, and when there are more of them, each new message reads everything again.

With `--llama-cpp-waiting-tokens`, the places are only for the active requests.
When all of them are taken, the conversation that was used longest ago leaves its
own. The stage copies what it has read to the RAM, and back when the next message
of that chat comes. A conversation takes the memory of the tokens that it has, not
of the longest one, and nothing before it has to leave.

Each stage does this alone, so there is no new message between the nodes. All of
them need the option, with the same tokens. The root decides which conversations
stay: it forgets the oldest ones when all of them have more than
`--max-retained-session-tokens`, which has to be within that limit.

The copies stay in the memory of the executor, like the places. They never go to a
disk, and they end with their conversation.

It is off by default, because it takes memory from the computers of others. An
automatic route turns it on with `runtime.llamaCppWaitingTokens`. The planner then
adds those tokens to what every node needs, and up to 64 conversations share them.
A node from before this version does not start with it.

## What stays exact

Nothing changes in what a stage computes, only when. Each request has its own
llama.cpp context. A chunk only stops after a matrix product or an attention, and
the quick operations that ggml joins with the next one stay together. The physical
test compares every output, bit by bit, of words inside a message inside a text
with those of the same inputs one after another.

A kept conversation gives the same scores as reading all of it again in the same
parts, also after it has waited in the RAM. The physical test compares the bits of
chats that take turns in one place with those of chats that never leave their own.
llama.cpp may round a chunk of another size differently, so when two words
are almost equally likely the answer may continue with the other one.

## What it costs

- **The long text ends later while others write**, by the time that the stages
  give to them. In the measurement, from 38 to 42 s with a chat that wrote all
  the time.
- **Memory.** Every request needs its own work buffers, about 15 MB in a stage
  with nine layers of Qwen3-4B. With 24 layers of Qwen3-30B-A3B they take 14 MB for
  chunks of 64 tokens and 47 MB for those of 256.
- **Later cancellation.** The chunks on the way of a cancelled text are still
  computed, and far stages have more of them. A stopped chat that is kept stays in
  the memory of the nodes for some minutes, like the others.
- **The memory of those that wait.** Each token of a conversation takes 164 KB in
  all the layers of Qwen3-14B, shared among the nodes. To put a conversation of
  500 tokens aside and to bring another one back took 55 ms in one node with the
  complete model.

## Limits

- Stages on a GPU, Torch stages, the Muse tail and node teams finish what they
  have begun. Keep their chunks small if several chats share them.
- On a slow link, a word still waits for what is being transmitted before it.
- With `--share-common-beginnings`, the root begins new requests only between two
  chunks, because one could copy the text that is being read.
- The computing time that a stage reports for a chunk includes what it served in
  the pauses.
- Conversations that wait were measured only on CPU stages. With a GPU they would
  leave its memory for the RAM.
- The root waits up to a millisecond before it looks again. Windows may round
  that up to 15 ms. It was not measured there.

## Not done yet

1. **Pauses on a GPU.** Between two operations it would have to wait for the GPU
   each time. A pause every few layers could be worth it.
2. **Dropping the chunks of a cancelled text** that wait in a stage.
3. **A root that computes several requests at once** still sends the texts by
   turns, with the configured chunks for each one.
