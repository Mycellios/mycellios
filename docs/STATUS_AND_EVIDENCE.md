# Status and evidence

## Private Salad dispatch

The operator CLI routes whole tasks to three endpoints. Qwen4 and private
Cyber can run independently. The media endpoint runs one job at a time,
including the image stage that precedes video. The memory plan is local
to each host. There is no remote tensor paging or cross-host VRAM pool.
The local TLS exercise used simulated endpoints for dispatch, failure
handling, authentication separation and media recovery. Physical concurrency,
peak memory, output parity and first-content latency remain unverified.
See [operator setup](../deploy/muse-router/README.md).

## Dividing a model between CPU nodes: summary, 2026-12-25

The sections below, down to the private node teams, measured private routes, almost
all of them of Qwen3 with the official llama.cpp b12613. Together they say:

- **To divide a model gives memory and room for more chats, not faster words for
  one chat.** The complete Qwen3-14B writes a word in 182 to 190 ms on one node.
  Two nodes with [words in advance](#words-in-advance-2026-12-24) needed about the
  same for free text, and were 1.3 to 1.4 times faster when a program was edited.
  Divide a model that does not fit in one node.
- **A model with experts is the best one to divide.**
  [Qwen3-30B-A3B](#a-model-with-experts-on-two-vms-2026-12-25), 18.6 GB, wrote 16 to
  19 words per second between two VMs, three times as many as the complete 14B in
  one of them.
- **More stages gain more with words in advance.** With four and one chat, a small
  model that guesses saved half of the time or more when a program was edited, and a
  fifth to a third with a story. With as many chats as nodes there is little left to
  gain.
- **What was read is worth keeping.** The next message of a chat of the 14B began
  after 3.3 s [instead of 32 s](#many-chats-on-one-route-2026-12-24).

What a private route of this kind does:

| Part | State |
| --- | --- |
| A long text gives way to the other chats | On |
| Every new message has a share of the time of each node | On |
| A node with the complete model serves several chats by turns | On |
| Models with experts, and chunks chosen for each text | On |
| One copy of the weights in each node | On for new packages |
| The last node draws the words of a temperature | On |
| Conversations that wait in the RAM, also after their answer is stopped | Off |
| Words in advance | Off |
| New chats that begin with a copy of the common text | Off, and the coordinator does not declare that text yet |
| Teams that divide the reading of a text | Off, only a private probe |

[This guide](DEVELOPMENT.md#turning-on-the-options-of-a-divided-route) has the order
in which to turn them on.

These did not help on CPU, so do not repeat them without a new reason:

- To compute each layer between several nodes. The waits left
  [no measured gain](../specs/node-teams/spec.md#discarded-or-not-worth-it-yet). The
  same list has other ideas about teams.
- One batch with a word of each of four requests. With three threads it wrote
  [1.3 times more words in total](#private-qwen3-4b-grouped-cpu-decode-2026-12-22), and
  each request got a third of its speed.
- The confidence of the small model
  [in each word](../specs/lookahead/spec.md#tried-and-left-out).
- Chunks of 512 tokens instead of 256 with the 30B: a text of 3,533 tokens took 51
  and 62 s instead of 49 and 52 s.

Still open:

- Two long texts between the two VMs
  [stalled for 63 and 163 s](#shared-beginnings-and-short-messages-2026-12-24), and two
  more took 37 and 45 s instead of 19 s. The cause of three of them is unknown.
- No GPU, Windows node, home connection or public route was tested, and physical
  separation of the two VMs was not established.

## The chunks of each text, 2026-12-25

A model with experts reads faster in larger chunks, but then the nodes wait longer
for the first one. The root now chooses
[the size for each text](../specs/shared-route/spec.md#each-text-has-its-own-chunks).

Qwen3-30B-A3B Q4_K_M ran in two stages of 24 layers on one VM, with three threads
each. Fixed chunks of 64 tokens and the chosen ones ran in turns, twice each.
Seconds until the first word:

| Text | Chunks of 64 tokens | Chosen, up to 256 | Size |
| ---: | ---: | ---: | ---: |
| 321 tokens | 4.7–4.8 | 4.8 | 128 |
| 612 tokens | 8.3–8.5 | 7.7–7.9 | 128 |
| 1,193 tokens | 16.5–16.9 | 14.4–14.6 | 192 |
| 3,534 tokens | 61.1–61.6 | 49.0–49.4 | 256 |

One stage alone shows where it comes from. These are the milliseconds for each token
of about 1,200, with three threads, in two rounds:

| Tokens in a chunk | 24 layers of Qwen3-30B-A3B | 18 layers of Qwen3-4B |
| ---: | ---: | ---: |
| 64 | 13.1–13.8 | 10.7–10.8 |
| 128 | 11.3–11.7 | 9.9–10.1 |
| 192 | 10.3–10.6 | 9.5 |
| 199 | 11.1–11.5 | not measured |
| 256 | 10.2 | 9.6 |

- **The other chats hardly notice it.** While a text of 1,192 tokens was read, a new
  message of about 30 waited 0.9 to 1.0 s with both, and 1.5 to 1.7 s with another
  chat that wrote. The words of that chat took 82 to 83 ms instead of 73 to 74.
- **On a slow link they would.** With both links at 20 Mbit/s, emulated in a private
  network namespace, chunks of 256 tokens left the other chat up to 0.8 s without a
  word instead of 0.2 s, and the text ended only 3 to 4 % sooner. That is why the slowest
  link limits the size. At that speed it stays at 64.
- **The memory of the program that computes** went from 466–476 to 522–530 MB in
  each stage, with four requests.
- **The rounding is not worse.** After the first 24 layers, the state of a token was
  4.3 to 4.5 % away from that of one token at a time, in the median, with chunks of
  2 and of 256 tokens alike. But it is another rounding, so an answer can change
  with the size. Three of the four texts above got another one.

No GPU, public route or pair of hosts was tested.

## New messages in a full route, 2026-12-25

With as many chats writing as nodes, there is always another word to compute, and a
new prompt hardly advanced. Now it has
[a share of the time](../specs/shared-route/spec.md#every-prompt-has-its-share-of-the-time)
of each node.

Qwen3-30B-A3B Q4_K_M ran in two stages of 24 layers on one VM, with three threads
each. The previous code and the new one ran in turns, three times each. Every
question got the same text in all of them. The answers of a group begin at the same
time and have at most 96 words:

| At once | First word of each one, before | Now | ms per word, before | Now | Until the last one ends, before | Now |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| One | 1.1–2.2 s | 1.0–2.2 s | 57–66 | 56–80 | 5.8–7.6 s | 5.7–7.4 s |
| Two | 1.0–2.2 and 2.5–4.8 s | 1.0–2.1 and 2.2–4.5 s | 60–68 | 58–75 | 8.0–8.6 s | 7.8–8.6 s |
| Three | 1.1, 2.3–2.5 and 6.4–6.6 s | 1.1, 2.2–2.6 and 3.4–3.5 s | 64–79 | 85–95 | 12.6–13.1 s | 11.5–12.0 s |
| Four | 1.1–1.3, 2.3–2.4, 6.3–6.7 and 11.1–11.9 s | 1.1–1.2, 2.3–2.4, 3.4–3.7 and 6.7–7.7 s | 60–91 | 114–132 | 14.9–15.8 s | 14.6–15.4 s |

- **The last chat of three or four waits about half as long**, and all of them end
  at the same time or sooner.
- **The others pay for it.** Their words take longer while somebody else's prompt
  is read, and more chats write at the same time.
- With only two chats nothing changes. A new message of about 30 tokens, while one
  chat wrote and another one sent a text of 1,192 tokens, also waited the same: 1.5
  to 1.9 s before and 1.5 to 1.7 s now. The words of the chat that wrote took 72 to
  79 ms instead of 64 to 67.
- **It could happen with any executor.** In a test with the real loops of the root
  and the stages, a tiny model and no pauses, a prompt of 100 tokens waited 4.6 to
  6.8 s, until the other chats ended. It takes 0.2 s now.

The VM also ran other jobs. No GPU, public route or pair of hosts was tested.

## One copy of the weights in each node, 2026-12-25

A node that prepares its layers for llama.cpp now downloads them as the
[file that llama.cpp loads](../specs/native-quantized-stages/spec.md#stage-packages).
Before, it wrote the downloaded tensors, then a package for any executor and then
the file for llama.cpp, and kept the last two. It also asks for four ranges at a
time now, and a start reads the weights once.

One VM prepared the first 24 of the 48 layers of Qwen3-30B-A3B Q4_K_M from
Hugging Face, 9.2 GB, from an empty directory. The earlier code ran twice, and
the new one three times:

| | Before | One copy, one range at a time | One copy, four ranges |
| --- | ---: | ---: | ---: |
| Download | 144–150 s | 143 s | 42 s |
| Until llama.cpp can load it | 217–255 s | 166 s | 61–67 s |
| Written to disk | 28.1 GB | 9.6 GB | 9.6 GB |
| Kept on disk | 18.9 GB | 9.6 GB | 9.6 GB |

The other VM, with the last 24 layers, needed 78 and 96 s with the new code while it
ran other jobs. Two packages of the same layers have the same id in both.

Then each half started with four threads, as a route of two nodes. The files were
out of the RAM in two starts and still in it in a third one. In the first node:

| | Before | Now |
| --- | ---: | ---: |
| Read by its programs before llama.cpp loads | 37.1 GB | 9.8 GB |
| Read from the disk | 19.0 GB | 9.7–9.8 GB |
| Until llama.cpp begins to load | 43–44 s | 23–35 s |
| Read from the disk in the third start | 18.9 GB | nothing |
| Until llama.cpp begins to load in it | 88 s | 11 s |

llama.cpp was then ready in 1.7 to 1.9 s instead of 7.0 to 9.3 s, with three
threads and the weights in the RAM. When it starts, a stage checks which sizes of a
batch give the same bits, and now it stops at the first one that does not.

- The file has the same bytes as the one that llama.cpp loaded before.
- **Only the nodes with llama.cpp can use these packages.** The other executors
  refuse them.
- A node that already has the earlier package keeps using both files. Its cache
  cleanup can now remove the second one, which used to stay forever.
- Before, the first package of a node could go through the temporary directory of
  the system, which is the RAM in many Linux systems.

The download depends on the connection of each node: these VMs are in a data
center. No Windows node or public route was tested.

## A model with experts on two VMs, 2026-12-25

The [quantized routes](../specs/native-quantized-stages/spec.md#stage-packages) now
accept `qwen3moe`, with llama.cpp only. To divide a model gives the memory of
several nodes, but not faster words, since a word goes through all of them. A
model with experts takes that memory and computes a small part of it for each
word.

Qwen3-30B-A3B Q4_K_M, 18.6 GB, ran with 24 layers in each of two VMs, which have
eight cores each. Every start answered the same four questions, one at a time,
with at most 96 words. These are the times of the last three:

| Threads in each node | Starts | First word | Each word after it |
| ---: | ---: | ---: | ---: |
| 3 | 3 | 1.1–1.6 s | 60–77 ms |
| 4 | 2 | 0.9–1.2 s | 53–63 ms |
| 5 | 2 | 0.9–1.4 s | 51–78 ms |
| 6 | 2 | 0.8–1.2 s | 108–218 ms |

- **It writes 16 to 19 words per second**, with four threads. The complete
  Qwen3-14B, which computes more for each word, needs 184 to 189 ms on one of
  these nodes with three threads. The quality of the answers was not compared.
- The first answer of each start was slower: 1.8 to 4.9 s until the first word
  and 76 to 124 ms for each one after it. In the first start of all, right after
  the files were written, the four needed 78 to 152 ms.
- With six threads, the other programs of the VMs have no cores left.
- The ten starts wrote the same four texts.
- With experts, only inputs of one token give the same bits as any other
  division, so a wave of guesses goes one token at a time.

[Words in advance](../specs/lookahead/spec.md) help more when the model has more
parts. These routes ran in one VM, so the numbers only compare ways to guess. The
three ways wrote the same texts. Milliseconds for each word after the first, with
two stages and three threads in each, in two runs. Another job used the VM in the
second run:

| Answer | Without guesses | Guessed from the text of the chat | Guessed by Qwen3-0.6B |
| --- | ---: | ---: | ---: |
| Edit a piece of code | 55 and 59 | 39 and 38 | 39 and 46 |
| Story | 56 and 57 | 55 and 56 | 51 and 81 |
| Email | 55 and 58 | 56 and 59 | 44 and 55 |
| Explanation | 54 and 57 | 56 and 58 | 55 and 69 |

With four stages, one thread in each and at most four guesses on the way, also in
two runs. Each stage has 12 layers and 4.2 to 4.6 GiB of files:

| Answer | Without guesses | Guessed from the text of the chat | Guessed by Qwen3-0.6B |
| --- | ---: | ---: | ---: |
| Edit a piece of code | 106 and 107 | 65 and 55 | 53 and 51 |
| Story | 107 and 107 | 116 and 110 | 82 and 81 |
| Email | 107 and 106 | 107 and 107 | 61 and 63 |
| Explanation | 107 and 104 | 104 and 105 | 82 and 84 |

With three or four chats at once in the two stages, the small model gave no
advantage.

A test with a tiny model compares two stages with the complete model. The VMs
also ran other jobs. No GPU, public route or certified node was tested, and
physical separation of the hosts was not established.

## Many chats on one route, 2026-12-24

The long text of a chat no longer stops the others that use the
[same route](../specs/shared-route/spec.md). The private engine ran Qwen3-4B
Q4_K_M in four stages of nine layers on one VM, with one thread per stage and the
pinned b12613 compact Haswell CPU backend. The previous code and the new one ran
in turns, and every answer had the same tokens with both.

A chat writes while another one sends a prompt of 933 tokens:

| Chunks of the prompt | One word, alone | Before | Now | Words written meanwhile, before and now | First word of the long prompt, before and now |
| --- | ---: | ---: | ---: | ---: | ---: |
| 64 tokens | 130–132 ms | 2,513 ms, 3,032 at most | 165 ms, 211 at most | 6 and 86 | 16.9 and 19.3 s |
| 256 tokens | 132–133 ms | 7,372 ms, 11,301 at most | 153 ms, 190 at most | 2 and 86 | 24.4 and 27.2 s |

A new message of about 30 tokens arrives while another chat sends a text of
1,400 words. Seconds until its first word:

| Chunks of the text | Alone | Before | Now | Before, with a third chat that writes | Now |
| --- | ---: | ---: | ---: | ---: | ---: |
| 64 tokens | 1.8–1.9 | 5.1 | 1.9–2.0 | 5.0 | 2.4–2.5 |
| 256 tokens | 1.8–1.9 | 17.2 | 1.9 | 17.7 | 2.4–2.5 |

Three texts that overlap, in chunks of 64 tokens. Seconds until the first word:

| Text | By turns, before | One after another, now |
| --- | ---: | ---: |
| 808 tokens | 29.9 | 20.3 |
| 808 tokens, 0.3 s later | 31.5 | 32.9 |
| 288 tokens, 0.6 s later | 19.4 | 7.0 |

The number of chunks on the way now follows the distance between the stages. To
test it, a private network namespace of the same VM added a delay to every hop
and direction, at 100 Mbit/s. Seconds until the first word of 1,068 tokens:

| Delay | Qwen3-0.6B, four chunks | The first text, and the later ones | Qwen3-4B, four chunks | The first text, and the later ones |
| --- | ---: | ---: | ---: | ---: |
| None | 5.6 | 5.6 and 5.5–5.6 | 11.6 | 11.6 and 11.7–11.8 |
| 20 ms | 6.1–6.2 | 5.9 and 5.6–5.7 | 13.1–13.3 | 12.2 and 11.7–11.9 |
| 50 ms | 7.4–8.1 | 6.9 and 5.7–6.0 | 17.3–17.4 | 13.5 and 12.3–12.4 |
| 100 ms | 25.9–26.1 | 10.3 and 7.6–7.9 | not measured | not measured |

The first two tests again between two VMs, in chunks of 64 tokens. The first and
the third stage ran in one of them and the other two in the other one. The same
code ran without the pauses (`--llama-cpp-uninterrupted`), twice, and with them,
five times for the words and twice for the new messages. The tokens were the same:

| | Alone | Without pauses | With pauses |
| --- | ---: | ---: | ---: |
| One word while a prompt of 933 tokens is read | 135–141 ms | 2,500–2,507 ms | 165–176 ms, and 259 ms in one run |
| First word of that prompt | 16.6–16.9 s | 16.8–16.9 s | 19.1–20.4 s, and 35.7 s in that run |
| First word of a new message | 1.8–1.9 s | 4.1 s | 1.8–2.0 s |
| The same, with a third chat that writes | 1.8–1.9 s | 3.7 s | 2.3–2.5 s |

In the slow run, other jobs took the CPU of one VM: the prompt alone also needed
21.9 s.

One node with the complete model also serves several chats at once now, with
llama.cpp. Qwen3-0.6B Q8_0 with one thread and two runs, with the same texts
before and now:

| One node | Before | Now |
| --- | ---: | ---: |
| First word of a new message, alone | 0.3–0.4 s | 0.3–0.4 s |
| The same while another chat sends a text of 1,192 tokens | 13.1–13.7 s | 0.3–0.4 s |
| The same, with a third chat that writes | 17.4–17.5 s | 0.6–0.7 s |
| First word of that text, with the new messages | 14.5–15.1 s | 16.5–18.5 s |
| First word of a story while an email is written | 3.4–3.5 s | 1.1–1.2 s |
| Until both end | 5.8–6.0 s | 5.7 s |
| First word of the last of three answers | 5.0–5.3 s | 2.2–2.3 s |
| Until the three end | 7.6–8.2 s | 7.5–8.2 s |

The same node can keep a conversation for its next message. The complete
Qwen3-14B Q4_K_M on one node, with three threads and two runs. The first message
has 807 tokens and the others are short. Seconds until the first word, with the
same three answers:

| Message | Reading all of it, as before | With the conversation kept |
| --- | ---: | ---: |
| First | 50.8–51.5 | 51.1–52.3 |
| Second | 54.2–54.7 | 4.4–4.5 |
| Third | 58.3–60.4 | 4.4–4.6 |

The kept conversations can now wait in the RAM of the nodes, so there may be many
of them. Six chats of about 460 tokens each send a first message, and then the
second one in the same order. With Qwen3-0.6B Q8_0 they were eight chats of about
620 tokens. Before, a node had places of 2,048 tokens for the active request and
for three kept conversations. Now it has one place, and 6,144 tokens for those
that wait, which is the same limit:

| First word of the second message | Before | Now | Memory of the executor, before and now |
| --- | ---: | ---: | ---: |
| Qwen3-0.6B, one node, two threads | 3.7–4.1 s | 0.4 s | 977 and 805 MB |
| Qwen3-14B, one node, three threads | 31.8–32.5 s | 3.3–3.4 s | 1,412 and 793 MB |
| Qwen3-14B, 20 layers in each of two VMs, three threads | 18.8–19.2 s, and 37 and 45 s in two | 3.4–4.2 s | 796 and 436 MB in the first node |

The memory excludes the weights, which are a file. The first messages took the
same time with both: 29.4–30.4 s with the 14B on one node, and 17.6–21.7 s on two.

A chat also stays when
[somebody stops its answer](../specs/shared-route/spec.md#an-answer-that-somebody-stops).
Its first message has 1,584 tokens. The client closes the connection and sends the
next one at once, with the conversation and one question more. Qwen3-0.6B Q8_0 ran
on one VM, with two threads in each node. Seconds until the first word of that
message, with the same answers before and now:

| Stopped | Before | Now |
| --- | ---: | ---: |
| After eight words, two stages, four runs | 8.8–10.3 | 0.4–0.5 |
| After five seconds, while they read the text, two stages, two runs | 10.9–11.0 | 4.1–4.3 |
| After eight words, one node with the complete model, two runs | 11.8–12.0 | 0.4 |

The first and the last row ran once more with the final code, while other jobs used
the VM: from 14.0 to 0.4 s and from 18.1 to 0.4 s.

- **The other chats hardly notice a long text**, whatever the size of its chunks.
- **The long text pays for it.** Its first word came 2 to 3 s later while the
  other chat wrote all the time.
- **The distance costs little** once the first text has shown it. Without that,
  one text after another would be slower than by turns between far stages: with
  three texts and 50 ms, all of them ended after 17.7 s instead of 13.6 s, and
  now after 14.4 s, with a shorter wait on average.
- A test with a real Qwen3-0.6B gives the same bits with words inside a message
  inside a text and with the same inputs one after another.
- Each request takes about 15 MB more in a stage of nine layers of Qwen3-4B.
- **On one node, each answer is slower while others are written**: 45 to 71 ms per
  word instead of 27 with two or three at once. All of them end at the same time
  as before.
- With Qwen3-0.6B, one of the three answers of a kept conversation was another
  text. Its scores were the same bits as after reading all of it in the same
  parts. llama.cpp rounds chunks of 64 tokens and shorter ones differently.
- **To wait in the RAM changes nothing in the answers.** The 14B wrote the same 12
  texts on one node and on two. Those of the five chats that were also asked while
  each kept a place of its own were the same too, and began after 3.2–3.3 s. One
  of the 12, and one of the 16 with the 0.6B, was another text than after reading
  all of it, because of that rounding.
- To put a conversation aside and bring another one back takes 55 ms with 500
  tokens of the 14B on one node, and 24 ms with 1,000 of the 0.6B.
- In one of the two slow readings between the VMs, the second node needed twice
  the time to compute, while a rendering job used the same VM. The other one left
  no record.

Except for the table with and without pauses and the last row of the one with
memory, each test ran on one VM. Both also had other jobs. The delays are
emulated, so they are not evidence between hosts. No GPU or public route was
tested, and physical separation of the hosts was not established.

## Words drawn by the last node, 2026-12-24

A request with a temperature now gets its words from the
[last node of the route](../specs/sampled-words/spec.md) instead of from the first one.

The previous and the new code ran in turns on a loopback route of two Torch
stages on one host. The model was small, with random weights and the vocabulary
of Qwen3 (151,936 words), so almost all of the time is the cost of drawing. Each
figure is the best of three answers of 24 words, in two runs. Every answer had
the same words with both versions:

| Request | First word of a 64-token prompt, before | Now | Each later word, before | Now |
| --- | ---: | ---: | ---: | ---: |
| Likeliest words | 11–12 ms | 11–12 ms | 9–11 ms | 10 ms |
| Temperature 0.7 | 1,396–1,483 ms | 13 ms | 153–210 ms | 11–12 ms |
| Temperature 0.7, `top_p` 0.9 | 1,415–1,420 ms | 14–15 ms | 311–354 ms | 13 ms |

The quantized models could not do it before: a request with a temperature failed
and took its route down. The real server then ran Qwen3-4B Q4_K_M in four
stages of nine layers on one VM, with one thread per stage and the pinned b12613
compact Haswell CPU backend. Milliseconds per word after the first one, one
request at a time, up to 96 words and one run of each:

| Answer | Likeliest words | Temperature 0.7, three requests | Likeliest, with words in advance | Temperature 0.7, with words in advance |
| --- | ---: | ---: | ---: | ---: |
| Edit a program | 129 | 130–137 | 54 | 50–57 |
| Tell a story | 129 | 132–137 | 106 | 100–104 |
| Write an email | 131 | 130–131 | 86 | 85–102 |

- **Drawing a word adds no measurable time** on this route.
- **[Words in advance](../specs/lookahead/spec.md) help as much with a
  temperature.** Each of the 12 requests gave the same text with and without them.
- A SmolLM2-135M divided between three real processes drew the same words as the
  complete model on one node.

No GPU, public route or pair of hosts was tested. The scores cross no network
now, but how much that saves between two hosts was not measured.

## Words in advance, 2026-12-24

The private engine ran Qwen3-4B Q4_K_M in four stages of nine layers, with the
pinned b12613 compact Haswell CPU backend and one greedy request at a time. The
root guessed the next words [in advance](../specs/lookahead/spec.md), from
repeated text alone or also with Qwen3-0.6B Q8_0. Every answer had the same
tokens with and without guesses.

Milliseconds per word after the first one. In one VM, with one thread per stage,
96 words and two runs:

| Answer | No guesses | Repeated text | With the small model |
| --- | ---: | ---: | ---: |
| Edit a program | 135–138 | 67–70 | 48–64 |
| Rewrite a text | 135–138 | 67–69 | 58–59 |
| Write JSON | 132–134 | 99–102 | 51–52 |
| Write a program | 131–137 | 128–130 | 60–90 |
| Explain | 132–133 | 132–133 | 104–106 |
| Tell a story | 131–133 | 131–132 | 104–106 |
| Write an email | 132–134 | 132–134 | 102–122 |

With 20 ms added to every hop between the same stages, at most eight guesses in
flight, 72 words and one run:

| Answer | No guesses | Repeated text | With the small model |
| --- | ---: | ---: | ---: |
| Edit a program | 222 | 92 | 68 |
| Write a program | 215 | 211 | 78 |
| Tell a story | 213 | 211 | 143 |
| Write an email | 214 | 218 | 142 |

Several answers at once, through the HTTP API of the complete server in one VM,
with one thread per stage, the small model and three runs:

| At once | ms per word, no guesses | With guesses | Seconds until the last one ended, no guesses | With guesses |
| --- | ---: | ---: | ---: | ---: |
| A program | 132–135 | 55–73 | 12.1–12.4 | 7.2–8.7 |
| A story | 132–134 | 91–116 | 15.1–15.3 | 11.2–13.7 |
| An email | 132–134 | 76–92 | 15.1–15.3 | 9.8–11.4 |
| A story and an email | 134–136 | 107–138 | 16.4–16.6 | 14.1–15.6 |
| A program and a story | 132–140 | 72–136 | 15.4–15.8 | 13.9–15.6 |
| The same program twice | 132–140 | 82–106 | 14.0–14.4 | 10.9–11.5 |
| Three answers | 136–141 | 130–155 | 17.9–18.5 | 17.5–18.4 |
| Four answers | 152–182 | 132–167 | 21.2–22.9 | 20.1–20.7 |

The same test between two VMs, two runs. The first and the third stage ran in one
of them and the other two in the other one, so every hop crossed an SSH tunnel:

| At once | ms per word, no guesses | With guesses | Seconds until the last one ended, no guesses | With guesses |
| --- | ---: | ---: | ---: | ---: |
| A program | 134–154 | 50 | 12.3–15.3 | 6.9 |
| A story | 134–148 | 87–89 | 15.3–17.2 | 10.8–11.0 |
| An email | 134–155 | 77–96 | 15.3–17.4 | 9.9–12.0 |
| An explanation | 137–209 | 88–93 | 15.6–23.9 | 10.9–11.3 |
| A story and an email | 135–182 | 108–123 | 16.5–20.9 | 14.2 |
| A program and a story | 133–139 | 75–125 | 15.7–15.8 | 14.3–14.4 |
| The same program twice | 133–138 | 75–100 | 14.0–14.1 | 10.2–10.5 |
| Three answers | 134–138 | 128–144 | 17.7 | 16.9–17.3 |
| Four answers | 152–158 | 138–157 | 20.1 | 19.1–19.3 |

Qwen3-14B Q4_K_M in four stages of ten layers between the same two VMs, with one
thread per stage, one answer of 64 words at a time and two runs. The small model
had two threads. Milliseconds per word:

| Answer | No guesses | Qwen3-0.6B guesses | Qwen3-4B Q4_K_M guesses |
| --- | ---: | ---: | ---: |
| Edit a program | 475–478 | 168–171 | 176–184 |
| Tell a story | 479–492 | 324–326 | 290–292 |
| Write an email | 478–496 | 259–263 | 222–227 |
| Explain | 489–622 | 327–335 | 278–286 |

A third run with Qwen3-4B, while other jobs loaded one VM, needed 175, 433, 232
and 456 ms.

The same four answers with the complete Qwen3-14B on one node, and between both
VMs in two stages, with three threads in each node. In the first of the two
nodes, one of the three threads runs Qwen3-0.6B. Milliseconds per word in three
runs on one node and two with each division:

| Answer | One node | Two nodes, 20 and 20 layers | Two nodes, 17 and 23 layers |
| --- | ---: | ---: | ---: |
| Edit a program | 182–190 | 142–148 | 135–141 |
| Tell a story | 184–189 | 190–194 | 171–179 |
| Write an email | 184–189 | 169–176 | 161–183 |
| Explain | 184–187 | 193–197 | 185–191 |

A fourth run on one node, while other jobs loaded the VM, needed 204 to 229 ms.

- **Slow networks gain more**, 1.5 to 3.3 times faster in this test, because a
  right guess avoids a complete trip.
- **Repeated text alone** helps when a text or a program is edited. With free
  text it made no clear difference.
- **A better guesser fits behind a larger model**, because each stage takes
  longer. Each word of free text took 10 to 15 % less time, for 2.5 GB in the
  root instead of 0.6 GB. It made no difference when a program was edited.
- **Two answers at once also end sooner.** With three or four, the four stages
  already have enough work, and the difference is small.
- **A second node hardly makes one answer faster when the model fits in one.**
  With as many threads in each node, two nodes gained 1.3 to 1.4 times when a
  program was edited, and about nothing with free text. Each of them needs half
  of the memory. In a separate program, one node that checked its own guesses in
  batches needed 159 ms to edit the program and more than without guesses for
  free text.

The VMs also ran other jobs, so differences of a few milliseconds mean nothing.
Between the two, the highest times without guesses are from the first run, when
one of them had more to do.
No GPU or public route was tested, and physical separation of the hosts was not
established.

## Shared beginnings and short messages, 2026-12-24

The private engine ran Qwen3-4B Q4_K_M divided by layers, with the pinned b12613
compact Haswell CPU backend. A new chat could
[begin with a copy](../specs/shared-beginnings/spec.md) of 957 tokens of common
text, the instructions and six tools of an agent. Its question added 27 to 31
tokens, and the next turn 27 more. The stages read what a turn added in one
chunk or in [pieces of 7 tokens](DEVELOPMENT.md#shared-beginnings-and-short-messages).
Seconds to the first token, from the fastest to the slowest run:

| Stages | Whole prompt | New chat with a copy | The same, in pieces | Next turn | The same, in pieces |
| --- | ---: | ---: | ---: | ---: | ---: |
| Two VMs, 2 stages of 3 threads | 12.7–16.1 | 1.01–1.10 | 0.95–1.28 | 1.01–1.10 | 0.91–1.21 |
| One VM, 2 stages of 3 threads | 11.9–12.0 | 0.92–0.99 | 0.81–0.91 | 0.92–0.95 | 0.81–0.82 |
| One VM, 4 stages of 2 threads | 10.7–11.0 | 1.41–1.53 | 0.89–0.98 | 1.45–1.49 | 0.90–0.97 |

- **A copy avoids almost all of the wait.** Each of the 24 chats that began with
  one gave the same tokens as reading its whole prompt with the same options,
  10 of them between the two VMs.
- **Pieces help with more stages.** They saved about 35 % with four stages and
  11 % with two. Between the two VMs the difference is within the noise.
- **Two long readings between the VMs stalled**, for 63 and 163 s. They are not
  in the table. Another 16 readings in a row took 13.5 to 17.9 s, so the cause
  is unknown. It never happened on one VM.

No GPU, public route or concurrent request was tested, and physical separation
of the hosts was not established. The test declared the common text, because the
coordinator does not do it yet.

## Private node teams on CPU, 2026-12-24

A [node team](../specs/node-teams/spec.md) divides the tokens of one request
between nodes that hold the same model. The
[private probe](DEVELOPMENT.md#private-node-team-probe) ran on two Linux x64
VMs joined by private SSH. Physical separation of the hosts was not
established. Both used the pinned b12613 compact Haswell CPU backend and three
threads for each member. The VMs also ran other work, so each team run is
compared with controls on the leader immediately before and after it.

| Work | Leader alone | Alone with guesses | Team of two |
| --- | ---: | ---: | ---: |
| Qwen3-4B, read a prompt of 981 tokens | 50.2, 51.4 tokens/s | 49.9, 51.1 | 88.0, 88.4 |
| Qwen3-4B, edit code: read 178 tokens, write 135 | 11.78, 11.43 s | 10.92, 10.80 s | 7.97, 7.69 s |
| The same edit, with other work on the helper's VM | 11.31, 11.64 s | 10.39, 10.94 s | 9.25, 8.81 s |
| Qwen3-14B, write 80 tokens of a story, first trial | 5.0 tokens/s | 5.2, 5.2 | 4.8, 6.3 |
| Qwen3-14B, the same story, second trial | 5.2, 5.2 tokens/s | 5.2, 5.1 | 5.3, 5.5 |

Every run gave the same scores after the prompt, bit for bit, and the same
token IDs as the leader alone. The first trial of the story reached its time
limit before the last control. Its first team run lost the helper to a moment
of load and finished alone. The probe now takes such a helper back during the
same answer.

- **Long prompts and answers that repeat their input are faster.** The team
  read at 1.7 times the speed of the leader, close to the sum of both members.
  It finished the edit in 67 % of the time, or 79 % with a busy helper.
- **Free text has no established gain.** The story ran from 6 % slower to 23 %
  faster than the mean of its controls. A small model made the guesses, and
  about 58 % of them were right.

The leader sent 79 MB of rows for the 981-token prompt and 30 MB for the edit.

### Remembered prompts

Members can [remember the rows](../specs/node-teams/spec.md#remembered-prompts)
of what they have read. This table gives the seconds until the first token, on
the same VMs with three threads for each member.

| Prompt | Leader alone | Team, new prompt | The helper remembers it | Both remember it |
| --- | ---: | ---: | ---: | ---: |
| Qwen3-4B, 981 tokens | 19.31, 18.87 | 10.91 | 5.74, 5.55 | 0.65, 0.60 |
| Qwen3-14B, 470 tokens | 29.12, 28.87 | 17.02 | 2.81, 2.66 | 1.70, 1.91 |

Every run gave the scores of the leader alone, bit for bit, and the same tokens.
Between the two VMs, 142 MB of rows of the 4B prompt arrived in about 5 s, which
is most of the time when only the helper remembers.

Real requests add new text to a remembered beginning. The team also divides a
short end of 16 tokens or more. Median seconds to the first token of four runs
each, with Qwen3-4B and 960 remembered tokens:

| New tokens | The leader reads them | Both read them |
| ---: | ---: | ---: |
| 22 | 0.86 | 0.70 |
| 45 | 1.35 | 1.09 |
| 63 | 1.76 | 1.28 |

These prompts were repeated on purpose. How much of real traffic begins alike
was not measured.

### Limits of these measurements

No GPU, public route, concurrent request or slow connection was tested. With
three and four members on a single VM, Qwen3-0.6B Q8_0 also reproduced every
score and token. Members on one host compete for its memory, so this only checks
the results. The SHA-256 of the files:

- Qwen3-4B Q4_K_M: `7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5`
- Qwen3-14B Q4_K_M: `500a8806e85ee9c83f3ae08420295592451379b4f8cf2d0f41c15dffeb6b81f0`
- Qwen3-0.6B Q8_0, which made the guesses for the story:
  `9465e63a22add5354d9bb4b99e90117043c7124007664907259bd16d043bb031`

### Packed CPU weights on one VM

The compact CPU mode maps the weights from the file. llama.cpp can also pack
them into extra memory. On one VM (AMD EPYC-Rome, AVX2) with Qwen3-4B Q4_K_M:

| Threads | Mode | Read 128 tokens | One token |
| --- | --- | ---: | ---: |
| 3 | Compact | 59.0 tokens/s | 54 ms |
| 3 | Packed | 42.8 tokens/s | 42 ms |
| 6 | Compact | 107.1 tokens/s | 33 ms |
| 6 | Packed | 78.1 tokens/s | 30 ms |

Packing made ordinary decoding 10 to 29 % faster and prompts 27 % slower, with
1.7 GB more memory. Each figure is the best of two short runs. Stages keep the
compact mode.

## Private Muse Glimmer 1.5 CPU split, 2026-12-22

The [private probe](DEVELOPMENT.md#private-muse-cpu-probe) ran the 30B
INT4 Q4_K model on two Linux x64 VMs. Physical separation of the hosts
was not established. Both used the pinned b12613 compact Haswell CPU
backend, one sequence and 512 positions. The first VM ran 24 blocks
and sent 6,656 FP32 values per position via private SSH. The second
ran 28 blocks and returned greedy token IDs. The complete model then
ran on the second VM with five threads. An earlier full-model load on
the first VM was stopped due to disk pressure before measuring output.

All six distributed numeric runs and both full controls matched on 24
generated IDs. The SHA-256 of all 15 × 202,048 FP32 prompt scores was
`c29eea0d5798c27beb8f664a0f3ae64cbb9fb378b244d1043a3c335439ba17a3`
in both configurations. Decode rates include transport and exclude the
first token. Two runs at four threads per VM yielded 2.24 and 1.99
tokens/s, five yielded 3.56 and 3.39, and six yielded 3.42 and 3.43.
The single VM yielded 4.09 and 4.19. Distributed startup took 18–59 s
including verification and self-tests, excluding initial file transfer.

The separate Spanish continuation matched all 32 IDs. At five threads
per stage it reached 3.59 tokens/s with 1.10 s to first token versus
4.25 tokens/s and 0.90 s on one VM. Load varied and samples were short.
The split reduced the weights per VM (8.32 and 9.14 GB versus 15.69 GB)
without accelerating this workload. No GPU, public routing, long-context
equivalence or multi-user capacity was tested.

## Private Qwen3-4B grouped CPU decode, 2026-12-22

Two Linux x64 VMs ran the official Qwen3-4B Q4_K_M GGUF (SHA-256
`7485fe6f11af29433bc51cab58009521f205840f5b4ae3a32fa7f92e8534fdf5`).
The lab used llama.cpp b12613 compact CPU, 512 positions per sequence,
four slots and private SSH. The head sent 2,560 FP32 values per stream
and the tail returned greedy IDs. Physical host separation is unverified.
This [private API](DEVELOPMENT.md#private-qwen-grouped-decode) has no
public route. The 3090 did not participate.

The initial 64-token prototype tried 24/12, 16/20, 20/16 and 12/24
layers. Peak aggregate decode was 25.93 tokens/s for four streams
at 12/24. Shared load varied strongly. The same split using the Engine
method at 128 tokens per stream yielded the following rates. Individual
controls ran immediately before and after the four-stream trial, with
an additional two-stream run before the last control at 5/6 threads.

| Threads per stage | One before | Four combined | Per stream | One after |
| --- | ---: | ---: | ---: | ---: |
| 5/6 | 5.04 | 10.13 | 2.53 | 5.86 |
| 3/3 | 15.57 | 19.84 | 4.96 | 14.72 |

At 3/3 threads the four streams took 29.59 s including 3.99 s for
serial prefill. The rates above exclude the first token of each stream
and include transport. The two Spanish inputs were enumeration and
story generation (38 and 39 tokens), repeated twice for four slots.
Every grouped output matched the corresponding single-model control
for two and four streams. Six different sequence orders, including
reversed and noncontiguous slots, reproduced the individual head
states exactly for the tested step. An eight-stream full-model prototype
diverged on the story and was excluded. Alternating two 32-token streams
with overlapping stages yielded 5.55 and 8.20 aggregate tokens/s between
serial controls of 6.83 and 14.98. No stable single-user speedup, optimal
placement or general numerical equivalence was established.

## Private Qwen3-30B-A3B CPU follow-up

On 2026-12-21 the same two-VM lab and 16/32 split below ran 18 ordinary
128-token controls across different CPU thread counts. Median decode rate
was 15.05 tokens/s (4.67–19.56). Four head and five tail threads reached
19.56 then 14.81. Five threads on both reached 18.32 and 18.71. Shared
load varied. Neither a stable 20 tokens/s nor an optimal split was established.

The seven repeat pairs below used the same 95-token input. Rates exclude
the first token and include transport. The other four controls bracketed
the draft and overlap experiments below. One interrupted 4/4 repeat was
excluded and rerun. All completed story outputs matched token for token.

| Threads (head / tail) | First run (tokens/s) | Repeat (tokens/s) |
| --- | ---: | ---: |
| 4 / 4 | 15.30 | 17.01 |
| 4 / 5 | 19.56 | 14.81 |
| 4 / 6 | 7.17 | 4.67 |
| 5 / 4 | 17.26 | 15.41 |
| 5 / 5 | 18.32 | 18.71 |
| 5 / 6 | 4.73 | 4.69 |
| 6 / 6 | 6.01 | 4.79 |

Both stages classified only batch size one as exact among sizes 1–5. With
four threads per stage, Qwen3-0.6B Q8_0 drafts of one through four tokens
peaked at 10.00 tokens/s (two proposals) between controls of 12.04 and 9.81.
Overlapping the first stage of a prediction with the second stage of the
current token gave 12.23 between controls of 19.21 and 15.68. All story
tokens matched. Drafting remains experimental.

Reusing 235 positions of a 256-token prompt changed punctuation. Reusing
192 positions instead kept complete 64-token batches and matched the cold
answer in one pair. First-token time fell from 5.38 to 1.39 seconds. This
single session test does not establish general prefix equivalence.

## Private Qwen3 split trials

On 2026-12-21 two Linux VMs ran loaded b12613 executors directly over SSH
with FP32 activations, six CPU threads per stage and one 4,096-position
sequence. Physical host separation was not established. After warmup, the
same 95-token prompt was decoded twice for 48 tokens with a short quiz in
between. Rates exclude the first token and include transport. The prompt
uses an empty thinking block, so earlier prompt trials are not controls.

- Qwen3-32B at 32/32 produced 2.23 and 3.16 tokens/s in Q4_K_M and 1.10
  and 0.94 in Q3_K_M (bartowski revision 533fbb1ae5f2ce96c9171acc169e1f68f9352eca).
  Moving the final eight Q4 blocks to a Windows laptop via a private bridge
  gave 1.42 and 1.34 with Radeon 890M Vulkan, 1.32 and 1.93 with laptop CPU.
- Qwen3-30B-A3B Q4_K_M (Qwen revision e4d4bafdfb96a411a163846265362aceb0b9c63a)
  produced 5.24 and 1.97 tokens/s at 24/24. Paired compute times suggested
  trying 16/32, which gave 9.26 and 12.00. Repeating 24/24 gave 11.82 and
  10.29. One 128-token trial per final split gave 13.36 at 16/32 and 10.12
  at 24/24. The large variation at unchanged placement prevents attributing
  the difference to the split alone.

These were experimental GGUF stage views outside normal MoE admission,
coordinator and API. The offline suggestion does not migrate live sessions.
Eight simple answers in a single prompt do not establish quality parity.

## Private Qwen3-32B draft and prefix experiments

On 2026-12-21 two Linux VMs ran 32 target blocks each from the same
Q4_K_M source below. The lab connected the native b12613 stage executors
over private SSH with FP32 hidden rows, six threads per stage and one
4,096-position sequence. It timed the loaded executors directly, excluding
the coordinator, public API and client. Both stages measured exact batch
sizes 1 through 7. Each accelerated output matched its ordinary greedy
control on this split. The earlier 32/26/6 run produced a different story
from token 9, including when the new split ran without proposals.

For 91 input positions and 128 output tokens in Spanish, the ordinary run
measured 0.95 tokens/s after the first token. A local Qwen3-0.6B Q8_0
draft model proposing up to three tokens reduced the 127 target passes
to 56 (71 of 167 proposals accepted) and measured 2.52 tokens/s. Running
the drafter on the Windows laptop with Vulkan measured 2.41 tokens/s,
54 passes and 73 of 161 proposals accepted. The laptop only proposed
tokens. The target ran entirely on the two CPU stages.

A second round used GOMP_SPINCOUNT=4000 and the Engine linear verifier
with the request-scoped draft provider. On the first 64 tokens of the
story, ordinary controls around the trials measured 2.57 and 1.54 tokens/s.
One, two and three proposed tokens measured 0.89, 1.95 and 2.50 tokens/s.
The one-token window reached 3.07 in the first round. Shared CPU load
varied, so these samples cannot establish a stable speedup or an optimal
window. On a separate 64-token verbatim copy task, prompt lookup proposed
49 tokens, all accepted, reducing 63 passes to 14. Generation measured
4.94 versus 3.14 tokens/s, with total time 23.21 versus 29.83 seconds.

Two completed prefix tests reused 606 of 623 input positions after changing
a capital question from France to Italy. Both returned the same seven tokens
as fresh evaluation (Roma). First-token latency fell from 61.67 to 13.42 s
and from 53.91 to 3.34 s. Total latency fell from 64.41 to 23.87 s and
from 55.92 to 5.24 s. The second round was terminated after its writing
tests and before the final cached result. The second pair above comes
from a separate complete rerun. These are direct, single-session laboratory
measurements with explicit cache truncation on both stages. No public
deployment or automatic activation was tested.

## Qwen3-32B prompt processing on three CPU stages

On 2026-12-21, revision `2584ceb0` repeated the private 4,096-token
experiment below on the same Windows laptop and two Linux VMs. The package
IDs, 32/26/6 layer split, tokenizer, memory limits, FP32 transport, single
sequence and three in-flight chunks were unchanged. The planner selected
64-token blocks. This trial also set six threads per stage and enabled
parallel startup on the three independent hosts. The root and the runners
avoided redundant GGUF scans within a launch. Each launch still authenticated
the pinned packages.

With the weights already staged, activation took 391.54 s. The model
retrieved two new four-digit codes at positions 11 and 2,034 in 248.10 s
and 242.73 s. Both calls used 4,087 input and 9 output tokens, with zero
reused KV tokens. The worker reported the first token after 243.05 s and
237.51 s. Each downstream stage processed 4,095 positions in 72 frames,
down from 264. Each FP32 boundary carried 83,874,000 bytes per long request.
The short controls returned París and 42 in 7.46 s and 6.87 s. The root
rejected 4,097 tokens and all three processes exited successfully.

The four earlier full-context responses averaged 935.28 s. These two
averaged 245.41 s. This comparison includes the launch settings and
variation in system load. In an isolated first-stage test using the same
32 layers and three threads, processing 64 input tokens as four blocks
of 16 took 10.39–10.41 s. One block of 64 took 5.00–5.29 s. The executor's
startup test grouped sizes 1 through 7 with single-token decoding. Each
16-token block fell in its exact verification window and ran as 7, 7 and
2 positions. A larger prompt block changed some floating-point values.
These retrieval checks do not establish output parity for arbitrary prompts.

Revision `fa040a6e` also skipped unused vocabulary scores on intermediate
compact CPU stages and read the sealed packages in 1 MiB blocks. An earlier
attempt on `84467e78` lost both worker connections through the laptop
during startup. The coordinator removed the reservation before any user
query completed. The cause of the missing heartbeats was not isolated.

The completed repeat used the **same four inputs and outputs** as
`55afd311` below, including the same token IDs for the two codes. With
the 64-token blocks, six threads per stage and parallel startup, the two
full-context calls took 235.83 s and 235.28 s. The mean fell from 997.30 s
to 235.55 s (4.23× faster). Mean time to first token fell from 987.83 s to
230.40 s. Each call used 4,087 input tokens and 9 output tokens without KV
reuse. Both downstream stages again reported 4,095 positions in 72 frames.
The short controls took 6.91 s and 6.79 s. Activation took 446.19 s with
the packages staged. The 4,097-token control returned HTTP 400 and all
three processes exited cleanly. The speedup includes both runtime settings
and code changes on shared hosts. These short outputs measure primarily
prompt processing.

A further run on `4f5e4af5` kept the same split and settings and preserved
the native completion reason. Its first startup lost both connections
through the laptop, as on `84467e78`. A fresh run passed all eight internal
checks. Activation took 721.02 s. Both requests supplied a four-digit
code near the start and asked for Spanish prose longer than
the 128-token output limit. Both returned the code and stopped at the cap
with `finish_reason=length`. Neither reused KV tokens.

With 91 input tokens, the first token took 10.53 s. The complete response
took 105.08 s. With 3,968 input tokens and 128 generated tokens, the same
measurements were 307.12 s and 422.86 s. The executor generated the remaining
127 tokens at 1.35 and 1.10 tokens/s, respectively. On the long request
both downstream stages processed 4,095 positions in 189 frames. The root
again rejected 4,097 tokens. All three processes exited successfully.
CPU availability varied during this run. The 4.23× figure above covers
only the two matched retrieval queries.

An isolated follow-up on the first 32 layers used a temporary 256-token
native batch limit and six threads. For 256 input positions, the medians
of three runs each were 10.97 s with blocks of 64, 10.59 s with 128 and
10.04 s with 256. All nine hidden-state digests matched. For the same
4,096-token context, llama.cpp reported a CPU compute buffer of 43.85 MiB
with a native batch limit of 64 and 175.38 MiB with 256. This increase
exceeded the first stage's 92 MiB of estimated headroom. The three-host
test kept the compact CPU limit at 64. The larger native batches were
tested only on the first stage.

## Qwen3-32B at 4,096 tokens on a laptop and two VMs

On 2026-12-21, revision `a7c928b7` completed two full-context chat
requests on three networked x64 systems. Two Linux KVM guests reported
different availability zones. A Windows laptop ran the final stage. The
experiment did not identify the physical hypervisors. It used the same
Qwen3-32B Q4_K_M file, tensor manifest and tokenizer revisions as the
two-computer experiment below.

Each system downloaded its assigned weights by range before activation.
The three disjoint packages covered all 707 tensors. A private coordinator
on the second VM required three measured CPU stages with fixed roles,
one sequence, three threads per stage and no retained sessions. After
reserving 256 MiB per node, the budgets were 10,752, 8,448 and 3,072 MiB.
Only one of 1,953 contiguous partitions fit in that order. No pair fit
these budgets. The planner selected 32, 26 and 6 layers, respectively.
All three llama.cpp b12613 executors reported CPU operation without
fallback. The coordinator relayed the engine streams. A temporary private
HTTPS endpoint on Windows forwarded the first VM's worker registration
and connection to the coordinator.

Activation took 943.22 s with the packages staged. The explicit 3,600 s
request deadline allowed up to half of the remaining time for the first
token on long internal requests. The engine processed prompts in
16-token chunks with up to three in flight. Each prompt contained a
different random four-digit code exactly once, with the retrieval
instruction at the end. The code at the start was returned correctly in
884.93 s and the code near the midpoint in 861.58 s. These are complete
client times, including prompt processing. The worker reported first
tokens after 876.84 s and 853.26 s. Both requests used exactly 4,087
input tokens including the template and 9 output tokens including the
empty reasoning block and stop token. The pinned tokenizer confirmed the
counts. Neither request reused cached input tokens.

Both downstream stages recorded 4,095 positions for each request. The
last generated token needs no further forward pass. Each FP32 boundary
carried 83,895,504 bytes per full request and the return channel carried
29,716 bytes. Short controls before and after returned París and 42.
Separately, the native root rejected 4,088 input tokens plus a 9-token
output reservation with HTTP 400. The coordinator withdrew the model,
released the reservation and closed the streams. However, the supervisor
signalled all executors at once. The middle process received SIGTERM,
the Windows process saw an unexpected EOF and exited with code 1, and
the root exited with code zero. The error followed the last response.

Revision `55afd311` let the root send the pipeline shutdown frame first
and allowed one bounded grace period for the remaining processes.
The same machines reused their local packages and the same partition.
Activation took 1,418.53 s. The short controls again returned París and
42. Two new random codes at the same positions were recovered in
973.45 s and 1,021.16 s, again with 4,087 input and 9 output tokens,
zero reused tokens and matching per-stage position and byte counts.
The root again rejected the 4,097-token control. Only the first
executor received an explicit stop request. This time all three
executors exited with code zero. Windows had as little as 351 MiB
available in the saved agent samples during this trial.

This was a private integration test with temporary agents and a fixture
activation authority. The harness added an export to the compiled
coordinator to observe state and shut it down. The run covers sequential
requests on this prepared route. Public admission, concurrent load
and general long-context accuracy remain unverified.

## Qwen3-32B on two computers

On 2026-12-21, revision `63c42cfe` ran
[Qwen3-32B Q4_K_M](https://huggingface.co/Qwen/Qwen3-32B-GGUF/tree/938a7432affaec9157f883a87164e2646ae17555)
on a Linux x64 VM and a separate Windows x64 PC. Both contributed to each
generation over a private network. The 19,762,149,024-byte GGUF had SHA-256
`efd971561896866f0e910cce52761ca77b1b138090c7f15fe284676d57d1f689`.
The [configuration and tokenizer](https://huggingface.co/Qwen/Qwen3-32B/tree/9216db5781bf21249d130ec9da846c4624c16137)
were pinned separately. Linux indexed the whole file before the trial.
Windows fetched assigned tensor ranges. Neither machine held a complete
set of weights during distributed generation. The index covered all 707
tensors, with manifest ID
`d1df5cebb25fdb24e46764c9f593a0b184da8816ac5659a39e50817433f128ce`.

### Fixed layer boundaries

The native pipeline used llama.cpp b12613 on CPU with four threads on
Linux and two on Windows, one sequence, 512 context positions, no retained
sessions and 5,120 FP32 values per position at each boundary. Two
authenticated test channels opened from Linux carried the engine protocol.
The first partition assigned 27 layers to Linux, 11 to Windows and the last
26 to Linux. Startup with prepared packages took 337.6 s. Short greedy
requests returned París and 42 in 230.12 s and 276.12 s. Linux executors
read an additional 40.50 GB and 50.22 GB from storage during the requests.
Stopping the Windows executor during a third request caused a transport
failure on Linux. That request produced no answer. The test required
forced cleanup and a fresh launch.

Moving the boundary to 43 layers on Linux and 21 on Windows put 12.90 GB
and 6.86 GB of tensor data on the two machines respectively. Startup took
309.0 s. The same requests took 6.97 s and 6.87 s with no additional
storage reads recorded by the Linux executor. A 184-token prompt returned
PINO in 25.24 s. These timings exclude startup and measure generation
through the engine, with three generated tokens per request including EOS.
The number of stages, memory pressure and execution order also changed.
Each timing represents one request under these conditions.

The second partition completed eight requests, including five through the
native chat API. The latter repeated the three answers, copied a fresh
four-digit code and streamed a correct explanation of ice buoyancy in
22 chunks. The explanation used eleven words against a ten-word limit.
An over-context request returned HTTP 400. The Windows stage processed
600 positions across the eight completions. The peers recorded matching
byte counts and stream digests in both directions, including 12,298,304
bytes sent to the Windows stage and 8,536 bytes on the token return path.
The second partition shut down cleanly.

After shutdown, an independent sequential replay of the 43/21 split and
a separate whole-model control each agreed with the live greedy decoder
at all nine output positions for París, 42 and PINO, including EOS. The
latter used a reconstructed, SHA-256-verified GGUF on Linux. One causal
batch scored the three recorded continuations in separate sequences,
using only preceding tokens at each position. This checks the argmax for
those prompts. It does not establish identical logits or parity on
arbitrary text.

### Private coordinator and memory limits

Revision `028e1b37` used a private Windows coordinator, two temporary
native CPU agents and a fixture authority for the same GGUF, tokenizer
and pinned Linux and Windows builds. The test harness exported the
coordinator instance to observe reservations and shut it down. The
request required two nodes. The test fixed their head and tail roles,
pre-staged the packages and required measured links. It left the layer
boundary to the planner. The workload used three threads per stage, a
4,096-token limit, one sequence and no retained sessions.

The combined default CPU offers fell below the size of the weights.
An explicit CPU memory offer raised the Linux allowance within its host
and owner limits. In the first trial the offers were 15,040 MiB for Linux
and 6,912 MiB for Windows with 256 MiB reserved per node. Four Windows
calibrations were unavailable before a fifth succeeded. Engine reserved
46 layers on Linux and 18 on Windows. The Windows stage became ready.
During Linux startup, 14 samples over 322 seconds showed the shared group
above 99.7% of its 17 GiB memory pressure threshold. The llama.cpp child
read an additional 19.79 GB from storage in that interval. The harness
stopped activation at 30 minutes and removed the reservation. No request
was served. Host-wide available RAM did not capture the group pressure.

With more free RAM on Windows, the second trial used 13,824 MiB for Linux
and 7,952 MiB for Windows. Of 63 possible splits only 42/22 fit the two
budgets at 4,096 positions. None fit at 8,192 in a separate cost check.
Windows reused 6.00 GB of staged weights and downloaded 1.13 GB for four
additional layers plus the GGUF header. Linux reused 12.63 GB of weights.
The Windows CPU probe used 63 samples per series with unchanged confidence
thresholds. Windows alone stayed out of service for 16 observations over
39.39 s, including seven after calibration. No reservation was created.

Windows was ready on the first 42/22 activation. The Linux executor
still incurred 495,809 major page faults and 34.87 GB of storage reads
by the last sample. The root launch hit its 20-minute readiness deadline.
The coordinator marked the reservation failed and started a new attempt.
Withdrawing the request released the reservations. Neither 4,096-token
trial served a chat request.

The next run reused the same packages and cached llama.cpp views with
a 1,024-token limit. Offers of 13,312 and 7,680 MiB kept 42/22 as the only
feasible split. The smaller context reduced estimated memory by 516 MiB
and 264 MiB respectively. Windows alone produced no reservation across
14 observations in 34.09 s.

With both nodes connected, the private coordinator selected the 42/22
split. The reservation first appeared 16.9 s after the request. Linux
hosted the first 42 layers and Windows the last 22, with 12.63 and 7.13 GB
of tensor data respectively. Both agents verified their own packages and
reported ready. The coordinator observed CPU execution on both stages
with no fallback. After eight startup inferences the client observed the
active route 1,192.8 s after submission. The short arithmetic canary
measured 1.70 generated tokens/s after the first token. This rate excludes
startup and prompt processing.

Five consecutive chat completions used the same reservation. The client
received HTTP 200 and a stop reason on all five. París, 42 and PINO took
23.90 s, 13.90 s and 44.62 s. Retrieving a fresh four-digit code from a
643-token prompt took 119.81 s. A one-sentence explanation of a telescope
took 37.99 s. These are client times to complete responses, including the
chat template and empty reasoning block. The remote stage recorded 35,
31, 190, 651 and 59 positions, matching each request's input and output
minus the final token. Both channels advanced for every response.
Including startup and shutdown, the direct link carried 29,250,064 bytes
from Linux to Windows and the relay carried 43,828 bytes back. Both
stages exited with code zero. The catalog entry and reservation were
removed and both channels closed.

The Windows agent reported as little as 568 MiB available in the saved
coordinator snapshots. This leaves little margin for other applications.
The run covers a single sequence and two prepared CPU machines in a
private lab. It does not qualify public serving, sustained load, GPU
execution or recovery during a 32B generation.

## Managed Qwen3-8B pipeline

On 2026-12-21 a private coordinator ran
[Qwen3-8B Q4_K_M](https://huggingface.co/Qwen/Qwen3-8B-GGUF/tree/7c41481f57cb95916b40956ab2f0b139b296d974)
on a Linux x64 VM and a separate Windows x64 PC. Both used the CPU with
llama.cpp b12613, 4,096 positions, one active sequence, zero retained
sessions and FP32 stage boundaries. The 5,027,783,488-byte GGUF has SHA-256
`d98cdcbd03e17ce47681435b5150e34c1417f50b5c0019dd560e4882c5745785`.
The [tokenizer and model configuration](https://huggingface.co/Qwen/Qwen3-8B/tree/b968826d9c46dd6066d109eabc6255188de91218)
were pinned separately. Windows fetched its assigned ranges. Linux also
held the whole file for indexing and independent reference runs.

The [private procedure](DEVELOPMENT.md#private-managed-gguf-pipeline)
used native worker and coordinator code with test identities, a fixture
authority and an in-memory coordinator store. Workers loaded verified
stage packages from private caches. Direct connections carried activations
and the return stream used the coordinator relay. All inputs were synthetic.

With each stage limited to well below the whole model's memory, the
planner chose consecutive ranges of 18 and 18 layers. The model was active
after 318 s. Three chat requests returned París, 42 and PINO,
including replies after two channel renewals. With lower
ceilings the same two nodes had 5,464 MiB usable against a 6,509 MiB lower
bound. The coordinator waited with no stage plan. A second Linux process
then joined. With no fixed layer counts the planner placed 9 and 9 layers
on Linux and 18 on Windows. The first three-stage route became active
after 359 s. Three control samples per route measured
4.19 and 3.97 generated tokens/s respectively in these conditions.

The intermediate process was disconnected between requests. The model
left the serving catalog and the old reservation and activation plans
were released within 1.85 s. A spare process on Linux took the same range.
The next successful chat response arrived 317.9 s after disconnection,
including validation and startup. Exactly one active reservation remained.

Separate token comparisons used three short chat tasks twice per topology
with greedy decoding. All six two-stage and six three-stage sequences
matched the whole-model reference. Each topology rejected a request over
the context limit with HTTP 400 and remained healthy. A prior exploratory
run without a chat template matched the whole model on only three of five
sequences across Linux and Windows. The two mismatches were identical on
direct and relayed paths. A Linux-only two-stage control reproduced the
whole model on all five. Exact agreement on arbitrary text across different
CPU builds remains unproven.

The channel lifetime was shortened to 75 seconds for the cross-host
exercise. Separate loopback tests sent 800 MiB each way through the
default 512 MiB channel budget, checking digests after two switches.
A simulated clock covered four renewals in twelve hours. These tests
do not establish twelve hours of continuous multi-host operation.
The eight-stage case is a planning check with synthetic links. The
multi-host trials do not qualify a third physical computer, GPU execution,
seamless recovery during generation, or a public rollout.

The managed trials used revision `5a956f42`. On the three-stage run the
Windows stage reported exit code 1 after explicit stop commands. The worker
agent exited normally and no test processes remained. A subsequent change
to close local executor pipes was checked on Linux. A fresh single-host
9/9/18 run replaced its middle executor between two groups of three chats.
All six sequences matched the reference. All four executors exited with
code zero and both pipes closed. This last check used one machine.

## Private 8B chat and packaged local model checks

On 2026-12-20 the Linux CPU root and worker stayed running on the same
VM for 74 authenticated 8B requests. Between 12:22:59 and 14:24:47 UTC,
all 74 returned the same requested four digits. Median response time was
7.91 s, excluding queue waits. The two process IDs did not change. The
first trial had ended normally after 14 replies when the shared queue
delayed the next request past the five-minute worker idle limit. The
second trial used a disposable copy of 546d101e with only that accept
timeout raised to 3,700 seconds. It tested intermittent requests with
the model kept loaded, not continuous throughput or the shipped idle policy.

On 2026-12-20 the signed macOS arm64 Desktop 0.122.0 package on an
8 GiB MacBook Air installed LFM2.5-350M in a disposable profile, measured
990 prefill and 80.9 generated tokens/s, unloaded and reloaded it via
automatic selection. All nine local Pi fixture turns completed on those
files, including a cold read (19.4 s) and a warm answer (0.6 s). Earlier
attempts failed under memory pressure. A diagnostic request returned
HTTP 409 with 475 MB available for a 797 MB requirement. The successful
run followed closing other applications. This was a local model test,
separate from distributed 8B execution and signed-in chat.

On 2026-12-20 a Windows x64 CPU root and a physical 8 GiB MacBook Air
arm64 CPU worker ran the [paired expert trial](DEVELOPMENT.md#paired-lfm2-experts)
over private mutual TLS. Both authenticated the pinned 8,868,428,480-byte
file. Root and worker used 4,608/256 MiB and 1,024/64 MiB host/cache
limits respectively. Both reported 415 remote rows, in 81 batches on the
root, with zero worker disconnects. The four greedy IDs (5242, 523, 3604,
1098) matched the independent reference below. Prefill took 6.63 s and
decode took 9.12 s. This single synthetic request measures correctness
only. It does not qualify automatic placement, speedup or sustained
performance across two machines.

On 2026-12-20 the [8B chat trial](DEVELOPMENT.md#private-8b-expert-chat)
ran as two CPU processes on the same Linux x64 VM. Agent's Pi verifier
streamed two Spanish answers with the same randomly chosen four-digit
reference. Only the first question supplied it. A third HTTP request
returned the requested three-digit number. The worker recorded 6,477
expert rows across three connections. The full-bank Transformers check
matched the four greedy predictions for the separate fixed test prompt.
A fixture exercised 128 stateless turns. These checks alone establish
neither multi-host execution nor sustained hardware performance.

In a separate run on the same date the Linux root connected to a
Windows x64 DirectML worker using its paired certificate's private IP.
Agent Pi streamed six Spanish turns in 385.15 s after startup, including
an induced transport interruption. A test harness shut down the real
TLS socket during a projection at layer 2 after the first output token.
The root reauthenticated the same worker and resumed. All six replies
contained the original random reference. The worker counted one disconnect
and six completed sessions. Their receipts agreed on 31,568 expert rows,
excluding the interrupted connection. The 64 GPU slots served 179 hits
with 6,749 uploads. The encoded RAM cache served 50 hits. This is a short
recovery check with synthetic data. It does not establish a speedup,
an hours-long soak or recovery after loss of the root process.

The published 0.120.0 Linux x64 Desktop package in an isolated profile
installed the 350M model, measured a streamed response at 60.1 generated
tokens/s and reloaded it through automatic selection. The separate Pi
verifier used those files for nine synthetic turns, including reading,
writing, editing, refusing an invalid edit and listing folders. The first
turn took 68.1 s and the next took 0.5 s. This checked packaged local
inference and Agent execution separately. It did not exercise signed-in
graphical chat or package the experimental 8B server.

On Windows x64 the verified 0.120.0 package ran in a separate profile.
The first 350M startup timed out. Repeating installation with the same
verified files measured 38.7 generated tokens/s and successfully reloaded
the model through automatic selection. The retry was manual on that
published binary. The Agent source change to retry an installation-time
startup timeout once requires a new package. A separate Windows run of
the bundled Pi verifier from Agent source used the installed files.
Windows refused replacement of an open destination note. After closing
the destination before the final identity checks, all nine synthetic turns
passed, including the edit and refusal cases. The cold turn took 24.4 s
and the warm turn took 0.6 s. This run did not qualify macOS.

## Private split chat with Agent

On 2026-12-19 a [private split chat trial](DEVELOPMENT.md#private-split-chat-with-agent)
used the pinned LFM2.5-1.2B-Instruct Q8_0 packages. A Linux x64 VM ran
layers 0–7 and a separate Windows x64 PC ran layers 8–15, both with
Torch 2.13.0 CPU. The stages exchanged FP16 activations and returned token
IDs on one GDLP connection over a private network. A direct HTTP request
in Spanish returned Rome. With a fresh tail, Agent's Pi verifier discovered
the authenticated model and streamed two Spanish replies containing the same
random four-digit reference. Only the first question supplied the number.
An arm64 Mac used Node over a private SSH tunnel to receive Madrid and the
end-of-stream marker from the loopback API. Windows recorded all three
generations on the same pipeline. The owner and shared-thread admission
checks used executor fixtures. No installed graphical client was exercised.

The Mac passed eight local stage tests with two optional cases skipped.
It had 1,750,859,776 bytes available for a tail requiring 3,792,152,576.
Its role in this chat was limited to the client. The trial covers manual
two-host CPU execution with synthetic messages. It does not establish
automatic placement, a split MoE, packaged Desktop support or hosted service.

The standby test used two loopback listeners on one host. Closing the first
engine between requests selected a fresh generation that produced the same
four tokens. The test exhausted both receipts. This checks recovery between
requests on one machine. The private chat selector was checked with Agent
component tests, including cancellation and a changed connection.

## Paired LFM2 experts

On 2026-12-19 the [paired expert trial](DEVELOPMENT.md#paired-lfm2-experts)
ran on a Linux x64 VM and a separate Windows x64 PC with a Radeon 890M.
Each held and authenticated the complete 8,868,428,480-byte Q8_0 file.
The Linux CPU ran the fixed layers, routing and selected even experts.
Windows ran the selected odd experts on DirectML. The mutually authenticated
TLS session carried 81 batches and both ends reported 415 expert rows.
Both hosts used a 768 MiB encoded cache allowance. Windows uploaded 237
expert triples and served 47 hits from 64 reusable GPU slots (2688 MiB).
DirectML had lost the device with the earlier 6144 MiB cache, despite
the higher reported memory budget.

One paired run and one Linux CPU run reproduced the independent four-token
reference below. Processing the six input tokens took 15.21 s paired and
6.09 s locally. The three subsequent tokens took 5.74 s and 3.94 s
respectively, excluding startup. The paired route was slower for this input.
The file counters measure authenticated reads, not physical SSD traffic.
This short synthetic run does not qualify sustained performance, failover
of the 8B model, use with private data, hosted access or an installed client.

## Local Magnitude expert paging

The [offline LFM2 MoE trial](DEVELOPMENT.md#local-magnitude-expert-paging)
is separate from the two dense models in Desktop. It does not qualify
automatic placement, a network replica, GPU execution or paid work.

On 2026-12-19 the Linux x64 VM ran the pinned LiquidAI LFM2-8B-A1B Q8_0
GGUF with two CPU threads and a 2048-token context. Two initial dense
blocks precede 22 sparse blocks. Each sparse block selects four of 32
experts per token. The fixed six-token prompt is the same as the dense
trial. The independent check used Transformers 5.14.1 with complete expert
banks, a separate Q8_0 decoder and no KV cache. It checked all four greedy
predictions in one causal pass, including the three incremental positions.
The predicted IDs were 5242, 523, 3604 and 1098.

Startup authenticated the entire 8,868,428,480-byte file, then reread
630,519,552 bytes of fixed tensors. These reads are separate from the
expert counters. The prefill used 297 distinct layer/expert pairs for six
rows. Subsequent decoding requested 88 experts per position. Each expert
uses 11,698,176 encoded bytes for its three projections. The 4096 MiB
budget admitted the uncached run and refused an additional 1280 MiB
cache (4,634,244,864 bytes required including reserves).

Two fresh processes generated identical IDs. Without a cache, all 264
expert requests after prefill read the file (3,088,318,464 bytes). With
a 4608 MiB budget and 1280 MiB cache allowance, 114 whole experts fit.
The cache served 86 requests (1,006,043,136 bytes), leaving 178 reads of
expert triples (2,082,275,328 bytes). That reduced post-prefill file
traffic by 32.6% on this prompt. Neither run had prefill hits. Across
prefill and decode, expert reads fell from 6,562,676,736 to 5,556,633,600
bytes. The uncached and cached processes peaked at 3,071,036 and
4,370,668 KiB RSS respectively. These figures exclude the reference run.

Loading took 26.80 and 30.60 seconds respectively, prefill through the
first token took 9.42 and 9.07 seconds, and the next three tokens took
4.71 and 3.20 seconds. These are single observations under varying load,
not a throughput comparison. The VM exposed a virtual disk. Logical file
traffic includes OS page-cache hits and cannot establish physical SSD
traffic, latency or performance on another host.

## Local Magnitude trial

On 2026-12-19 the [local client](DEVELOPMENT.md#local-magnitude-inference)
ran on a shared Linux x64 CPU VM with no GPU. The two services ran separately
on loopback. Each received the same four counting prompts, temperature zero,
up to 64 output tokens. Medians exclude the first request. Output rates
include prefill and client time. Approximate memory figures sum resident
memory across each service process tree sampled every 150 ms from launch
through the last request, so shared pages may count more than once.

- Magnitude 0.3.41 with LiquidAI/LFM2.5-350M-GGUF Q8_0
  (`657e078c94084481950a2d555a941481f715536b`), after a separate load and
  chat probe, produced 60, 64 and 64 output tokens. Median first visible
  text took 71 ms, throughput was 76.6 tokens/s and sampled peak RSS was
  1,883 MiB. Initial tuning previously exceeded 95 seconds. A repeat
  with the tuned configuration after a restart took 2.67 s to first text
  on the first request, then 63 ms median and 82.4 tokens/s, with 1,791 MiB
  peak RSS. Direct JSON and the Engine stream agreed on three arithmetic
  prompts. Both Spanish variants of two plus two were wrong (3 and 5),
  while the English variant returned 4. Use this small model only to test
  transport in this setup.
- Native Mycellios with Qwen/Qwen3-0.6B
  (`c1899de289a04d12100db370d81485cdf75e47ca`), one CPU stage, four
  threads, float32 and no retained sessions, produced 64 tokens per run.
  Median first visible text took 310 ms, throughput was 5.0 tokens/s and
  sampled peak RSS was 3,338 MiB.

These measurements cannot rank engines. Magnitude rejected the Qwen3
architecture and tokenizer, and the native selective loader rejected LFM2
without a certified adapter. Model sizes, precision, threading and cache
conditions differ. The trial covers local text generation only. GPU memory,
SSD expert streaming, energy use, network work and settlement were outside
this local benchmark.

## Magnitude network trial

On 2026-12-19 the [whole-model replica](DEVELOPMENT.md#opt-in-magnitude-network-replica)
test used one Linux x64 VM, an in-memory coordinator, a signed test worker
with a fixture build ID and the real Magnitude 0.3.41 loopback service.
LFM2.5-350M Q8_0 on CPU matched the same reference for three timed samples
after warm-up (54 output tokens each). A separate text request completed
through the coordinator with observed usage. The reference compares output
consistency only. The local quality limitations above still apply.

Two simulated services on the same host exercised selection by measured
speed and rerouting after an owner pause. An isolated PostgreSQL test used
simulated CUDA hardware, a test receipt ID and test funds. One 30-microunit
charge credited the owner with 24 microunits under the fixture pricing
policy. A changed device fingerprint blocked settlement and a retry did
not duplicate payment.

No second physical computer, physical CUDA execution, split model, production
account, live Credits transfer or production rollout was tested.

## Magnitude LFM2 layer trial

On 2026-12-19 the [manual CPU executor](DEVELOPMENT.md#magnitude-lfm2-layer-trial)
used LiquidAI LFM2.5-350M Q8_0. The reference loaded the decoded GGUF weights
into Transformers 5.14.1 `Lfm2ForCausalLM` and recomputed the full prefix at
each step in FP32. The input was `The capital of France is` with BOS. The
golden values are in [the timing workload](../python/tests/benchmark_magnitude_lfm2.py).

On one Windows x64 PC, the 16-layer stage matched all six prompt projections
and 12 greedy continuation tokens. Two local processes running eight layers
each matched all 12 continuation tokens over GDLP with both FP32 and FP16
activations and three-token prefill chunks. The tail reported 838,981,632
bytes of resident FP32 parameters, excluding cache and runtime overhead.

A Linux x64 VM also passed the single-host checks. For the two-host trial
the Linux VM ran layers 0–7 with Torch 2.13.0 CPU. A separate Windows x64
PC ran layers 8–15 on CPU with Torch 2.9.1 (ROCm build). Both hosts built
identical packages independently. The root used only the head package
with local child creation disabled. The reverse TCP connection timed out.
Using one private NetBird connection initiated by the root, the startup
probe completed and both fresh requests matched all 12 reference tokens
with FP16 transport. The tail logged 13 forward calls and 17 input positions
per request (six prompt tokens plus 11 generated tokens fed back), then
zero active requests and zero history bytes. The two-host result includes
one VM. Two bare-metal hosts were outside this trial.

### Fixed-workload timings

On 2026-12-19 the [timing trial](DEVELOPMENT.md#comparing-a-complete-model-with-a-split-route)
added LiquidAI LFM2.5-1.2B-Instruct Q8_0. Each run used two CPU threads
per stage, three-token prefill chunks, one request at a time and fresh
history. One warmup and five timed requests per route each had to match all
12 greedy tokens from the corresponding full-prefix Transformers reference.
The following are independent medians. First and last token times start at
generation, excluding model loading. Decode covers the 11 intervals after
the first token. Elapsed time includes the prefill and any GDLP transport.

| Q8_0 model | Execution | First token (ms) | Decode (tokens/s) | Last token (ms) |
| --- | --- | ---: | ---: | ---: |
| 350M | VM CPU | 295 | 15.35 | 998 |
| 350M | PC CPU | 342 | 13.72 | 1163 |
| 350M | PC DirectML | 122 | 21.68 | 617 |
| 350M | VM CPU + PC CPU | 377 | 10.06 | 1494 |
| 350M | VM CPU + PC DirectML | 253 | 13.40 | 1083 |
| 1.2B Instruct | VM CPU | 930 | 5.79 | 2833 |
| 1.2B Instruct | PC CPU | 1118 | 4.59 | 3783 |
| 1.2B Instruct | PC DirectML | 609 | 10.95 | 1998 |
| 1.2B Instruct | VM CPU + PC CPU | 1126 | 4.42 | 3617 |
| 1.2B Instruct | VM CPU + PC DirectML | 726 | 6.59 | 2379 |

In the split runs the Linux VM owned layers 0–7 and the Windows PC owned
8–15 over one private GDLP connection with FP16 activations. The externally
started tail reported its actual backend, 13 forward calls, 17 positions
and zero remaining history on each of the 24 requests. For 1.2B, the
head held 2,634,302,464 bytes of weights and the
tail held 2,583,930,880. Each host used fewer parameter bytes than a full
copy. The combined total increased because both stages use the embedding
matrix. The complete model on the Radeon had the lowest median elapsed time
for both sizes. Splitting a model that fits on this PC did not improve it.

The Linux VM used CPU Torch 2.13.0. On the same Windows x64 PC, both CPU
and DirectML used Torch 2.4.1 and Transformers 5.14.1 in an isolated
environment with torch-directml 0.2.5.dev240914. The AMD Radeon 890M shares
host memory. The complete models used 1,417,935,872 and 4,681,362,432
bytes of FP32 weights respectively. These counts exclude workspaces and
history. They are neither download sizes nor peak memory measurements.

The ROCm runtime reported the device but the first tensor transfer timed
out. It yielded no inference result. DirectML passed the FP16 matrix check.
Padded KV writes initially diverged on the second generated token. The
reported DirectML measurements use a contiguous committed prefix and
explicit masked attention in FP32. In a separate 350M DirectML check, two
interleaved requests both matched the reference after appending six
extra positions to one and rolling that request back to its prompt.

This short, fixed-input trial is specific to these hosts and their load.
It does not qualify other devices, long contexts, SSD expert streaming,
automatic placement, paid service or the Magnitude desktop runtime.

### Private route selection under a memory budget

On 2026-12-19 the [source-only selector](DEVELOPMENT.md#choosing-a-route-within-a-memory-budget)
ran the same fixed input on the Linux VM and Windows PC above. Each selected
route reproduced all 12 reference tokens on one warmup and three fresh
timed generations.

- With 4 GiB available to the selector, the VM kept 350M on its CPU.
- With a 7,000 MiB budget on the PC, both CPU and DirectML qualified for
  1.2B Instruct. The selector recomputed the earlier local medians from
  the five samples per device and chose the Radeon. At 4 GiB it rejected
  both full-stage options.
- With 4 GiB per host, the VM rejected the full 1.2B stage and requested a
  ready tail. After the PC loaded layers 8–15, the VM selected layers 0–7
  on CPU and the external DirectML tail over FP16 GDLP. Median first token
  was 921 ms, decode was 6.43 tokens/s and elapsed time was 2,627 ms.
  For each request the PC recorded 13 forward calls, 17 positions and zero
  remaining history. At 1 GiB the VM rejected even the first eight layers
  before loading weights.

For 1.2B the estimates including histories and workspace were 5.92 GiB
for the complete model, 3.64 GiB for the head and 3.53 GiB for the tail.
These are admission estimates. Both hosts had additional physical memory.
This trial used trusted timing files and an operator-started private peer.
It does not establish a hard memory ceiling, automatic worker discovery
or production routing.

### Dense layers read from local storage

On 2026-12-19 the [opt-in disk trial](DEVELOPMENT.md#running-dense-lfm2-from-disk-on-one-host)
used the pinned Q8_0 stages above. With the earlier selector, the VM rejected
350M at 1,536 MiB and 1.2B Instruct at 3,072 MiB. Neither budget admitted
even the first eight resident layers. With paging enabled, the trial ran
on CPU on one host at a time. All six runs below matched all 12 reference
IDs on the warmup and each of three timed generations.

| Host and model | Budget with paging | Peak resident / paged (GiB) | Elapsed resident / paged (s) | Decode resident / paged (tokens/s) |
| --- | ---: | ---: | ---: | ---: |
| Linux VM, 350M | 1,536 MiB | 1.82 / 1.00 | 1.00 / 6.35 | 15.90 / 2.04 |
| Windows PC, 350M | 1,536 MiB | 1.68 / 0.85 | 1.34 / 14.15 | 11.53 / 0.93 |
| Linux VM, 1.2B Instruct | 3,072 MiB | 4.93 / 2.02 | 2.69 / 24.80 | 6.01 / 0.52 |

Each measurement used a fresh process. The resident runs had a budget of
7,168 MiB on Linux and 4,096 MiB on Windows. Peak memory includes imports,
loading and warmup. It uses maximum RSS on Linux and peak working set on
Windows. Compare within each host. Elapsed and decode are separate medians
for generation only, using two threads and three-token prefill chunks.

The paged 350M runs kept two of sixteen blocks resident and loaded and released
the other fourteen on each of 52 passes, reading 13,857,419,264 logical
bytes across the four generations. The 1.2B route used the same two-block prefix
and read 49,845,399,552 logical bytes. Decoding the streamed tensors took
61.15 s across all four generations. Waiting for the reader took 24.86 s.
At 1,024 MiB even the minimum working set failed admission.
The counters exclude startup verification and cannot distinguish OS cache
hits from physical disk reads. Both machines had additional RAM. The test
does not establish a hard memory limit, SSD bandwidth or sparse expert
execution. These dense models need every layer for every forward pass.

### CPU paging with reusable buffers

On 2026-12-19 we reran the previous pager at `1f260c00` and the
[updated pager](DEVELOPMENT.md#running-dense-lfm2-from-disk-on-one-host)
in separate processes on each host. Both used the same sealed package,
memory budget, two CPU threads and three-token prefill chunks. Each of
the 24 generations, including warmups, matched its 12-token reference.
The times below are medians over the three timed generations per process.
They exclude startup. The baseline comes from this repeat of the trial.

| Host, model and budget | Elapsed old / new (s) | First token old / new (ms) | Decode old / new (tokens/s) | Peak memory old / new (GiB) |
| --- | ---: | ---: | ---: | ---: |
| Linux VM, 350M, 1,536 MiB | 6.40 / 3.02 | 975 / 595 | 2.03 / 4.53 | 1.00 / 0.95 |
| Windows PC, 350M, 1,536 MiB | 14.16 / 5.93 | 2,272 / 1,012 | 0.91 / 2.24 | 0.85 / 0.85 |
| Linux VM, 1.2B Instruct, 3,072 MiB | 24.24 / 9.77 | 3,730 / 1,760 | 0.54 / 1.37 | 2.02 / 1.88 |

The new reader alternated between two slots within the same encoded
memory bound, using 42 batches per pass for 350M and 36 for 1.2B.
Each pair had identical admission estimates, logical bytes read and
728 layer loads and releases per process. The 1.2B run preserved the
1,024 MiB rejection. On that model, conversion time across all four
generations fell from 58.64 to 10.95 seconds. The compute thread waited
16.76 seconds for checked reads, down from 25.09 seconds.

Peak memory includes startup, measured as peak RSS on Linux and peak
working set on Windows. These are short trials with the earlier version
run first. OS caching and machine load can affect the results. The tests
do not isolate physical SSD throughput or establish long-context speed.

### Reusing verified compressed weights during generation

On 2026-12-19 we compared the pager at `59f4e2be` with the
[bounded cache](DEVELOPMENT.md#running-dense-lfm2-from-disk-on-one-host).
Each pair used fresh CPU processes on one host with the previous version
first, the same sealed Q8_0 package, two threads and three-token prefill
chunks. All 32 generations including warmups matched all 12 reference
tokens. Times are medians of three measured generations after one warmup.

| Host and model | Elapsed old / new (s) | First token old / new (ms) | Decode old / new (tokens/s) | Peak memory old / new (GiB) |
| --- | ---: | ---: | ---: | ---: |
| Linux VM, 350M | 2.97 / 2.02 | 608 / 539 | 4.63 / 7.43 | 0.93 / 1.20 |
| Windows PC, 350M | 5.63 / 4.89 | 1076 / 945 | 2.42 / 2.97 | 0.85 / 1.10 |
| Linux VM, 1.2B Instruct | 10.06 / 8.17 | 1999 / 2119 | 1.36 / 1.82 | 1.84 / 2.45 |
| Windows PC, 1.2B Instruct | 18.26 / 15.87 | 3251 / 3282 | 0.73 / 0.85 | 1.81 / 2.43 |

Both versions admitted the same two-layer prefix at 1,536 MiB for 350M
and 3,072 MiB for 1.2B. The cache used space reserved for three inactive
requests. Its peak was 266,488,832 bytes for 350M and 650,930,176 bytes for
1.2B. It returned to zero when each request ended. The 1.2B stage still
refused a 1,024 MiB budget on Linux.

Across 52 passes per process on either host, logical file reads for paged
weights fell from 13,857,419,264 to 1,065,955,328 bytes for 350M and from
49,845,399,552 to 18,600,751,104 bytes for 1.2B. Cache hits account for the
difference. Every run still expanded and released 728 FP32 layers.
The wait for the reader across four generations of 1.2B fell from
14.73 to 6.72 seconds on Linux and from 8.26 to 2.52 seconds on Windows.

Peak RSS on Linux and peak working set on Windows include loading.
Generation times exclude startup. Actual memory use increased within
the same admission estimates. Both hosts had spare physical RAM. The
measurements include OS caching and host load. They cannot establish
physical drive traffic or speed under four simultaneous requests.

### First token with bounded paged prefill

On 2026-12-19 the Linux VM compared the [local disk route](DEVELOPMENT.md#running-dense-lfm2-from-disk-on-one-host)
at `e4c8bf6b` with the same route using a prompt chunk cap of 32 tokens
instead of three. Each sample used two CPU threads, a fresh request and
the same sealed Q8_0 package. Each configuration ran in a new process.
Times are medians of three generations after one warmup, excluding startup.

| Model | First token, 6 inputs, old / new (ms) | First token, 65 inputs, old / new (ms) | All 12 outputs, 6 inputs, old / new (s) | Highest process RSS (GiB) |
| --- | ---: | ---: | ---: | ---: |
| 350M | 531 / 302 | 4366 / 767 | 1.98 / 1.74 | 1.21 |
| 1.2B Instruct | 1657 / 899 | 16053 / 2669 | 7.24 / 6.41 | 2.50 |

The standard six-token prompt ran on the old version first. Both versions
matched all 12 reference IDs on every generation. For the synthetic input
we repeated the same six IDs and took the first 65. We ran the new version
first and generated one token, checked against full-prefix Transformers.
All 32 generations including warmups passed. For the shorter input, prompt
passes fell from two to one. For 65 tokens they fell from 22 to three.
The decoder still needs one pass per subsequent token.

Both models kept two layers resident. The budgets stayed at 1,536 MiB for
350M and 3,072 MiB for 1.2B. The latter still rejected 1,024 MiB. Peak RSS
includes loading. These single-request results cover short inputs on Linux.
They do not establish Windows performance, concurrency or latency near
the context limit.

### Decoding after the first token with paged CPU weights

On 2026-12-19 the Linux VM compared `9617eb07` with the
[updated scale conversion and cache selection](DEVELOPMENT.md#running-dense-lfm2-from-disk-on-one-host).
The updated version ran first in each pair. Both ran in fresh processes
with two CPU threads, a six-token prompt, a 32-token prompt chunk cap and
the same sealed Q8_0 package. All 16 generations including warmups matched
the 12 reference tokens. Each timing is the median of three samples after
one warmup. Decode rate excludes the first token. Elapsed time includes
it and excludes startup. Peak RSS includes loading.

| Model | Decode old / new (tokens/s) | Elapsed old / new (s) | First token old / new (ms) | Peak RSS old / new (GiB) |
| --- | ---: | ---: | ---: | ---: |
| 350M | 7.48 / 7.99 | 1.78 / 1.69 | 310 / 317 | 1.20 / 1.20 |
| 1.2B Instruct | 1.87 / 2.17 | 6.82 / 5.99 | 949 / 926 | 2.47 / 2.48 |

Both versions kept two layers resident at 1,536 MiB for 350M and 3,072 MiB
for 1.2B. Each process expanded and released 672 paged layers. Cumulative
conversion time including warmup was 3.18 / 2.70 seconds for 350M and
11.51 / 8.96 seconds for 1.2B, old / new. On 1.2B the corresponding
wait for the reader was 5.89 / 5.20 seconds. Logical file reads for
paged weights were 17,370,210,304 / 17,369,849,856 bytes. OS caching and other work
on the host can affect these short trials.

The CPU conversion test checked every finite binary16 scale against the
canonical decoder using signed byte samples. These results cover one
active request on Linux. Windows performance remains unverified for this
revision.

### Startup through the first token with paged CPU weights

On 2026-12-19 we compared `31de90ad` with the
[updated stage inspection](DEVELOPMENT.md#running-dense-lfm2-from-disk-on-one-host)
on the Linux VM. Each model ran in three pairs of fresh processes, with
the old version first in pairs one and three. Each process used the same
sealed Q8_0 package for that model, two CPU threads, six prompt tokens and
a 32-token prefill cap. All 48 generations including warmups matched the
12 reference tokens.

| Model | Startup to first token old / new (s) | Selection (s) | Engine load (s) | Setup reads (GB) | Peak RSS (GiB) |
| --- | ---: | ---: | ---: | ---: | ---: |
| 350M | 3.59 / 2.05 | 1.29 / 0.51 | 1.96 / 1.21 | 4.26 / 1.99 | 1.20 / 1.20 |
| 1.2B Instruct | 11.24 / 6.34 | 4.12 / 1.65 | 6.17 / 3.71 | 13.97 / 6.50 | 2.48 / 2.49 |

Each time is a separate median over three process starts. We timed from
entry into route selection through the first token of the warmup, including
selection, engine construction and initial processing. We excluded imports
and argument parsing. Both versions used the same probe on the first token
callback. The new command also recorded this interval independently.

Setup reads count logical bytes from the stage weights through engine
construction, including repeated headers, verification and resident
weights. They exclude generation. Each package inspection now uses its
own verified header. Launch still checks the package again and the pager
independently verifies the full file and each tensor range.

Peak RSS is the maximum across the three processes. The budgets stayed at
1,536 MiB for 350M and 3,072 MiB for 1.2B. Both retained two resident
layers and the same admission estimates. The larger model still rejected
1,024 MiB. Host load and OS caching can affect timing. These measurements
do not isolate physical SSD reads or establish startup latency on Windows.

### Paged CPU inference with shorter histories

On 2026-12-19 the Linux VM ran the [local disk trial](DEVELOPMENT.md#running-dense-lfm2-from-disk-on-one-host)
with two settings. Each pair below gives the 2048-token default followed
by the explicit 512-token context with a smaller memory budget. The limit
includes both prompt and output. The same lower budgets were rejected at
2048 tokens on both `a355d80a` and the updated version.

| Model | Budget (MiB) | Peak RSS (GiB) | Generation (s) | Decode (tokens/s) | Logical reads (GB) |
| --- | ---: | ---: | ---: | ---: | ---: |
| 350M | 1536 / 1024 | 1.20 / 0.91 | 1.72 / 2.54 | 7.83 / 4.92 | 1.07 / 10.42 |
| 1.2B Instruct | 3072 / 2048 | 2.48 / 1.49 | 5.95 / 9.12 | 2.19 / 1.35 | 17.37 / 45.80 |

The shorter context reduced the four-history reservation by
384 MiB for 350M and 624 MiB for 1.2B. At the lower budgets all
16 blocks were paged, up from 14. Less memory was available for caching
compressed weights. Generation took longer. The 512-token runs still
refused 896 MiB for 350M and 1792 MiB for 1.2B.

Each model ran in fresh processes, first the previous revision at the
original budget, then the shorter context and finally the updated default.
All 24 generations, including warmups, matched their 12 reference tokens.
Default admission estimates, layer counts and logical reads matched the
previous revision. Generation times and decode rates are medians of three
runs after one warmup, with two CPU threads and six input tokens. Logical
reads cover all four generations and exclude startup. Peak process RSS
includes loading. The host had spare RAM. The budget guides
admission. Actual memory use depends on the host and workload.

A separate check against full-prefix Transformers compared the first output
after 65 inputs at the default and 511 inputs at the shorter limit on both
models. These single-host measurements do not establish physical SSD
traffic, Windows performance or simultaneous request throughput.

## Hosted web platform phases 3, 4, 6 and 7 (room) - implemented, 2026-11-29

Phase 3 adds the `db` capability: documents shared per app and Space, private
documents under `people/{self}`, owner-frozen rules, forced row-level security
and the Mico tools `app_db_read` / `app_db_write`. Phase 4 adds `self`: a viewer
with `interact` or more saves a regenerated page as a new live revision, the
bridge supplies the revision it rendered (a newer one is a `conflict`), the live
revision's grants are kept, and read-only viewers get `null`. Phase 7 `room` adds
ephemeral presence and short text among the people viewing one app, off unless
`MYCELLIOS_HOSTED_WEB_ROOM_ENABLED` is `true`: an opaque host-chosen session, only
`interact` posts, public visitors read without posting, presence expires after 15 s
and messages after an hour. For hosted production, set the flag on the Agent API member through Nucleus and promote a qualified release. Verify the running API receives the setting, then check presence and messaging with two accounts, including a read-only viewer. `assets` remains a planned capability. Phase 6 adds `connectors`
and `model`, both off unless the operator sets
`MYCELLIOS_HOSTED_WEB_CONNECTORS_ENABLED` or `MYCELLIOS_HOSTED_WEB_MODEL_ENABLED`.
Connector calls use the viewer's own MCP server or Composio connection and the
revision's frozen tool allowlist; model asks use only the deployment default,
without tools, paid from the viewer's Credits with a per-person UTC-day
allowance. Neither reaches public-only visitors, and an editor's draft preview
is owner-only. The owner still cannot change the per-app model allowance from
the UI; the column keeps its 1-Credit default.

Qualified in the repository: the isolated PostgreSQL verifier
(`scripts/verify-hosted-webs-db.ts`) with the real migrations, including eight
`db` cases (cross-person writes, undeclared paths, conflicts, `self`, private
rows, RLS denials, public visitors, frozen rules, deletion); the additive
migration compatibility check; the focused contracts, db, API, bridge, runtime,
Mico-tool and i18n suites; the `self` service unit tests (interactor save with
preserved grants, view-only and public refusal, stale-revision conflict, missing
capability) plus its contracts, bridge and runtime tests; the `room` service tests
(presence heartbeat, an interactor's post read by another viewer, view-only and
public refusal, the operator switch) and its contracts, bridge and runtime tests;
`model-credits.postgres.test.ts` (22/22, including the
daily allowance and concurrency); and `tsc --noEmit` for the touched workspaces.

NOT qualified: a real browser session between two accounts on a published `db`
app; a real page that regenerates and saves itself; real MCP, Composio or
default-model calls and a real paid run; `row-security.postgres.test.ts`; the
Desktop typecheck; the full suites.

## Two physical computers, generic pipeline — measured, unsigned, 2026-11-24

The first run of `docs/TWO_HOST_QUICKSTART.md` on two physical machines, using
the same home LAN and commit e56e1d76. It is a measured run, not a signed
receipt, so the gate stays open (see below).

| Setting | Value |
| --- | --- |
| Model | Qwen/Qwen3-0.6B, revision c1899de2, adapter `transformers-qwen3-v1` |
| Host A | Windows 11 x64 PC, AMD Ryzen AI 9 HX 370, 31 GB RAM |
| Host B | MacBook Air, Apple M1, 8 GB RAM, on battery |
| Route | layers 0–13 (root and API) on host B, layers 14–27 on host A |
| Execution | host B (root) on the M1 GPU through MPS in float16, as reported by the root server; host A on CPU, where the installed PyTorch has no accelerator; one thread per stage, fp16 activation codec |
| Transport | TCP between the two stages over the LAN; host A to B ICMP RTT 5–7 ms minimum, 14–47 ms mean, spikes up to 644 ms |

- **Parity**: the greedy canary produced the same 7 token ids, with the same
  hash, as the complete model on one machine (`canary_reference`, float32
  CPU), in every run.
- **Activation**: 48–66 s from launch to a passing canary, about 40 s of it
  process startup.
- **Throughput**: `api_benchmark`, 5 requests of 32 tokens at concurrency 1,
  in two runs:

  | Run | Tokens/s | TTFT mean / p95 | TPOT mean / p95 |
  | --- | ---: | ---: | ---: |
  | 1 | 3.9 | 744 / 990 ms | 241 / 265 ms |
  | 2 | 4.9 | 565 / 719 ms | 193 / 214 ms |

- **Peak memory**: sampled every 2 s as the sum of all Python processes on
  each host: about 2.35 GB on host A, which also ran the benchmark client,
  and about 1.1 GB on host B.
- **Failure**: SIGKILL of host B's processes 8 s into a 200-token request.
  The request failed with a connection error, the coordinator marked the
  route failed and exited, and no stage, server or launch-agent process
  remained on either host. The root has no standby, so no recovery is
  claimed.
- **Cleanup**: no process remained on either host after any of the four
  launches, including the two that failed.

Missing for a signed receipt:
- a measured link from host B to host A, since host A drops ICMP;
- a signed artifact;
- host B on mains power.

Every result covers this one small model. The device was chosen automatically and the first\nversion of this section wrongly said both stages ran on CPU in float32.

The run found one concrete gap. The planner put the root on host B, but the
template's return endpoint and API host named host A. The tail stage on host A
then dialed itself and failed after a 300 s connect timeout. Compilation now
refuses such a route at once and names the root node; the quickstart pins the
root with `stageRoles`.

## Verified node runtime updates — source candidate, 2026-11-23

`specs/node-runtime-auto-update/spec.md` adds a signed `node-app` component.
The bundled Windows supervisor launches it and restores the previous or
bundled app when it fails boot health. Owners can opt in to automatic updates
of their own nodes on the stable channel. Only focused unit and in-memory
coordinator tests cover it.

It is off in production, for these reasons:
- there is no stable signing key;
- the coordinator has no feed configured;
- the opt-in release job (`node-components` in `installer-release.yml`) is
  not enabled.

The release job signs `python-product` and `node-app` from one revision into
one stable `win32/x64` manifest. Focused tests publish it to an in-process
coordinator and activate it on a test node; it has never run in CI. A real
staged `node-app` passed its canary locally. Installer layouts now include the
root `package.json` and `python/` that `main.js` reads; earlier ones lacked
them, and no installed MSI has been checked.

Existing nodes need one manual runtime installation before they can receive
anything. No physical node has received a published release. Desktop and
runtime packages are never installed automatically.

## Privacy from node owners — merged, not yet in production, 2026-11-21

`specs/node-owner-privacy/spec.md` phases 1-5 and the first parts of phase 7
are in `main` (#412, #413, #416, #417, #419, #420, #422, #424, #427). At the time of
writing the production coordinator still ran 0337e753; none of this has served
a real request yet, and worker changes reach PCs with the next Desktop release.

What the code does, verified by focused unit and integration tests only:

- A node receives a per-worker session pseudonym and no privacy policy, region
  or participant names. Its failure logs and `task.fail` carry no content.
- Assignment is uniform among routes within 10 % of the best score and
  estimated service time, ranked with coordinator-measured speed rather than
  the node's claims.
- Pieces of one recording sharing a dispersion group never reach the same
  worker, identity, owner or public network; the Speakr bridge keeps it off.
- Workers that announce an in-memory X25519 key receive sealed offers
  (per-lease ephemeral key, AES-256-GCM bound to the lease). A local end-to-end
  test ran a real coordinator and worker over the sealed path.
- Operator revocations with a `node_privacy_violation` reason expel the owner
  account; bait tripwires are logged when `MYCELLIOS_TRIPWIRE_SECRET` is set.
  The per-owner node limit, closed cell admission and the rejection hold are
  off until configured.
- Contribution-funded requests run only on native replicas whose fresh,
  worker- and build-bound qualification lets settlement verify them; otherwise
  they fail before dispatch with the same 502 clients already received.

Not established: any behavior on physical contributor PCs or across two
physical computers, bait detection in practice, and protection against an
owner who reads process memory or runs a modified worker, which the design
explicitly does not claim.

## Qwen3-4B Q4_K_M llama.cpp stages on one machine — exploratory, 2026-11-26

Not a physical claim under the evidence policy below: one Windows PC (AMD
Radeon 890M integrated GPU), llama.cpp b12613, the pinned
[Qwen3-4B-Q4_K_M.gguf](https://huggingface.co/Qwen/Qwen3-4B-GGUF/blob/bc640142c66e1fdd12af0bd68f40445458f3869b/Qwen3-4B-Q4_K_M.gguf)
and its [tensor manifest](https://github.com/Mycellios/mycellios/releases/tag/gguf-qwen3-4b-q4-k-m-456ad55a32c3)
(id `456ad55a…`, 398 tensors).

Split at block 18 against the unsplit model, 48 greedy tokens, 8 mixed and 8
copy prompts:

| Backend | Split == unsplit | Rollback redo | 17-position waves |
| --- | ---: | ---: | --- |
| CPU | 16/16 | 16/16 | 45–47 of 47 positions (batch classes) |
| Vulkan | 15/16 | 15/16 | 45–47 of 47 positions |

The one Vulkan difference is a flip where the reference margin was 0.023
logits, the batch coupling already recorded below.

`llama_cpp_profile` on the stage package for blocks 0–18, built by
`native_gguf_remote fetch-stage` with range requests from the Hub:

| Backend | Decode p50 | Prefill p50 | Exact micro-batches |
| --- | ---: | ---: | --- |
| Vulkan | 122 ms/token | 13.0 ms/token | 1 |
| CPU, 8 threads | 98 ms/token | 21.1 ms/token | 1–3 |

`scripts/build-llama-cpp-engine-authority.mts` turns these into an engine
activation authority with reference costs of 100 and 15 ms/token.

## Quantized llama.cpp stages on one machine — exploratory, 2026-11-22

Not a physical claim under the evidence policy below: both stages ran on one
Windows PC (AMD Radeon 890M integrated GPU) with an emulated 28 ms one-way
delay, over the real server and stage processes and their loopback sockets.

`specs/native-quantized-stages/spec.md` phase 1 runs a sealed native GGUF
stage package through a pinned, unpatched llama.cpp build (b12613) in a
Torch-free child process. SmolLM2-1.7B-Instruct, Q4_K_M, two stages split at
block 12, 8 greedy requests per corpus, two rounds:

| Arm | Mixed chat | Copy-heavy |
| --- | ---: | ---: |
| Torch on DirectML, float16 (2026-11-22, one round) | 3.68 tok/s | 4.72 tok/s |
| llama.cpp CPU, no speculation | 9.8–10.0 tok/s | 9.4–10.2 tok/s |
| llama.cpp CPU, fused lookup | ×1.17 | ×1.75 |
| llama.cpp Vulkan, no speculation | 9.7–10.4 tok/s | 9.8 tok/s |
| llama.cpp Vulkan, fused lookup | ×1.05 | ×1.51 |

Every speculative answer was byte-identical to non-speculative decoding: 64 of
64 across CPU and Vulkan. Each stage measures at startup which micro-batch
sizes give the same bits as one-position execution (1–7 on this CPU, only 1
on this Vulkan build) and cuts verification waves to those sizes. On Vulkan
that makes a wave cost about as much as its positions decoded one by one, so
speculation gains less there.

An earlier pass on the same day had one chat request take 205 s instead of
about 10 s. It did not recur in a traced rerun or in the two-round run above,
after the benchmark started waiting for the previous run's processes to exit.
It is attributed to a leftover process still using the GPU, but that is not
proven.

## Speculative drafting over a two-machine relay route — exploratory, 2026-11-21

Not a physical claim under the evidence policy below. TTFT, peak memory,
machine identity receipts and native transport were not recorded.

| Setting | Value |
| --- | --- |
| Model | SmolLM2-360M-Instruct |
| Root, layers 0–16 | Windows desktop CPU |
| Tail, layers 16–32 | Separate Linux server on another network, CPU |
| Transport | SSH stdio relays over the private overlay VPN, measured route RTT 57–73 ms |
| Requests | 16 greedy requests per arm |

Every arm returned text byte-identical to non-speculative decoding.

| Arm, k=16 | Copy-heavy | Mixed chat |
| --- | ---: | ---: |
| No speculation | 4.09 tok/s | 4.39 tok/s |
| n-gram | ×2.79 | ×1.05 |
| fused lookup | **×3.97** | ×1.06 |
| 135M draft model | ×0.77 | ×1.07 |
| fused lookup + draft model | ×1.64 | ×0.48 |

The first run exposed a controller defect. Once a one-token draft was judged
beneficial, larger sizes were never probed, so a 55 ms route stayed at one
draft token per round trip. Probes now explore larger unmeasured sizes while a
smaller size is enabled.

A local draft model sharing the root CPU lost throughput. Fused drafting with a
model also enabled four-token waves that were slower on mixed chat. Draft
models therefore remain an operator choice, not a default.

A follow-up on one machine used the real adaptive controller: two processes,
an emulated 28 ms one-way delay and mixed chat. Fused lookup with a draft model
improved from ×0.40 to ×0.52 of non-speculative decoding once the model ran
only for enabled or probing waves, with 522 model calls reduced to 344. Output
stayed identical. It remains slower because the controller still measures
free lookup drafts and paid model drafts together; separating their costs is
open work.

The same follow-up ran the root stage on an AMD Radeon 890M through DirectML.
The root ran ×1.29 faster than on the CPU. Fused lookup reached ×2.94 on
copy-heavy prompts and ×1.02 on mixed chat, compared with the same GPU without
speculation.

A 135M draft model now resolves to DirectML. It produced the same tokens as on
the CPU but was not faster at one token per step, so fused drafting with it
stayed slower: ×0.40 on mixed chat and ×1.76 on copy-heavy prompts.

On DirectML, 1–2 of 16 speculative answers differed from non-speculative GPU
decoding. Multi-token verification rounds differently from one-token decode,
so near-tied greedy tokens can change. On the CPU every answer was identical.

The controller was then reworked on the same single-machine GPU setup. Each
draft source now has its own measurements, free sources are tried before the
paid model, a deferred provider reports how many tokens it can supply, and
measured sizes are re-probed while their optimistic bound can still win.

| Arm, GPU root, steady state | Copy-heavy | Mixed chat |
| --- | ---: | ---: |
| No speculation | 6.5 tok/s | 6.8 tok/s |
| Fused lookup | 21–22 tok/s | 8.3–8.5 tok/s |
| Fused lookup + draft model, before | 16 tok/s | ×0.45 of no speculation |
| Fused lookup + draft model, after | 21–22 tok/s | 8.7–8.9 tok/s |

Before the rework a size-8 probe returned seven tokens, was never recorded as
measured and ran the model on every step. Afterwards the model ran 13–14
times per session and then stopped. Enabling a draft model no longer costs
throughput on hardware where it loses. Whether it wins on a discrete GPU is
not measured.

A further follow-up on 2026-11-22, same single machine and emulated delay,
looked at the answers that differed on DirectML. The cause is float16
arithmetic. In the Torch stage runner every decode batch size gives different
bits; the logits move by about 0.1 in float16 on DirectML and by about 0.00006
in float32 on DirectML or on the CPU. With the existing
`--dense-compute-precision float32` on the DirectML root:

| SmolLM2-360M, GPU root | Speculative answers equal to non-speculative | No speculation | Fused lookup |
| --- | ---: | ---: | ---: |
| float32, mixed chat | 16 of 16 | 6.9–7.0 tok/s | 8.4–8.9 tok/s |
| float16, mixed chat | 15 of 16 | 6.6 tok/s | 8.1–8.3 tok/s |
| float32, copy-heavy | 16 of 16 | 5.9–6.8 tok/s | 18.1–21.8 tok/s |
| float16, copy-heavy | 14 of 16 | 5.4–5.8 tok/s | 14.4–17.7 tok/s |

Float32 is not a general default: one decode step of the complete
SmolLM2-1.7B took 597 ms in float32 against 157 ms in float16 on the same GPU.

SmolLM2-1.7B with both stages on that GPU in float16, 8 requests per arm, one
round:

| Arm, k=16 | Copy-heavy | Mixed chat |
| --- | ---: | ---: |
| No speculation | 4.72 tok/s | 3.68 tok/s |
| Fused lookup | ×3.29 | ×1.12 |
| Fused lookup + 135M draft model | ×2.74 | ×1.42 |

One of the 8 mixed-chat answers with fused lookup differed from non-speculative
decoding, as expected in float16.

Stage compute dominates this route: about 157 ms per step against a 56 ms
emulated round trip. `specs/native-quantized-stages/spec.md` records a
prototype that runs layer ranges on quantized weights through an unpatched
llama.cpp build. On the same PC it decoded the complete 1.7B model in 28–34 ms
per step, and a two-stage split gave tokens and cut-point hidden states
identical to the unsplit model. It is a prototype outside the runtime, on one
host.

## Windows companion dock local repair, 2026-11-16

Companion windows wait for their populated renderer and native ready-to-show
before showInactive. Windows retains topmost placement using the existing Koffi
dependency and a fixed own-window SetWindowPos fallback with no activation,
movement or resizing. Native windows resolve the packaged dist/assets icon.
The scoped regression coverage passed 52 unique tests, including renderer
handshake, native placement and icon paths. Full suites were not run.

A remote packaging job prepared a bounded repair of the installed Windows
0.3.54 archive, changing only dist/main.js, dist/companion.js and
dist/companion-preload.cjs. The standard Electron ASAR reader verified all 7,017
packed files and preservation of the 34 external resources. The installed
candidate archive SHA256 is
`c3c1c9076bcdf59baccfe2a2bc967d305c46594813721729f0b5d9b97fd430ec`.
The original archive and preferences were backed up; the profile was not changed.

Physical Windows verification passed on the real installation: the dock rendered
the account's agents with the main window minimized; clicking its Mycellios
agent restored the main window and opened that agent's conversation. The main
window displayed the Mycellios icon. Evidence and local repair receipts live in
`outputs/dock-icon-fix-20261116` outside this checkout. This is a local repair,
not an official release, production deployment or Mac/Linux physical validation.

Follow-up Windows shell verification found a stale Start Menu Electron shortcut
pointing to a development electron.exe and claiming the packaged AppUserModelId.
It was moved into a recoverable local backup without changing the current
installed archive or profile. Development source now uses a separate .dev
AppUserModelId; the packaged upgrade identity remains unchanged. The two scoped
package metadata tests passed. A native Windows full-screen capture confirmed
the actual taskbar displays the Mycellios mark after reopening the installation;
the cropped evidence is `outputs/dock-icon-fix-20261116/mycellios-taskbar-verified.png`
outside this checkout. The source prevention change has not been published.

## Model diagnostics and native transport recovery, 2026-11-15

Models presents the coordinator's requested-model readiness and next step, with
existing diagnostics folded below. Agent's Mycellios provider links to the
public network overview. No planner, retry controller, endpoint or operator
permission was duplicated. Browser fixtures covered desktop and narrow layouts;
fixtures do not qualify real inference.

Native workers retain one outstanding RTT ping and recover silent sockets through
the existing reconnect/offset-ACK path. Artifact preparation is cancelled when
its owning connection is superseded. Model-free contributors remain available
without claiming a loaded model. An occupied root HTTP port receives a private
loopback port through the existing authenticated relay; unrelated listeners and
tensor routes remain unchanged.

A remotely built private native candidate passed structure, architecture, native
TypeScript and 55 focused regressions. The installed candidate on two physical
Windows computers completed pinned SmolLM2-360M-Instruct generation across CUDA
RTX 2060 and DirectML Iris Xe, with GPU execution and no CPU fallback. An internal
API request returned `2 + 2 = 4` in 2297.7 ms. The temporary activation was removed
normally; original requested models, settings and runtime files were preserved.
Cold preparation required verified cache prepopulation because one peer's weak
Wi-Fi repeatedly congested downloads. This is not proof of uninterrupted Wi-Fi,
chat/AntSeed delivery, public-model steady serving or full-model output parity.

A separate database outage was recovered using the original container, image,
data mount and cluster identity. The private relay now derives its device number
from the original filesystem UUID and live mount instead of pinning a reboot-
sensitive number; seven isolated guard cases passed. No restore, migration or
data deletion was performed. Private operational receipts remain outside Git.
Full suites and public Desktop packaging were not run for that private candidate.

## Cadencia — local browser speech editing, 2026-11-11

Hifa Store includes the first-party Cadencia app. It reads an explicitly selected
video/audio file locally, proposes padded low-energy gaps and stable periodic
voiced-sound intervals, lets the owner audition before/after and adjust/enable
individual cuts, then renders an actual edited MP4 or supported WebM locally.
Original files are unchanged. Possible elongated vowels default to unselected:
this acoustic heuristic is not transcription or forced word/phoneme alignment,
and cannot decide whether a sustained sound is an intentional expression.

The browser media dependency is pinned to Mediabunny 1.65.2 with its MPL notice.
Decode is incremental, DSP runs in a cancellable worker, imports are bounded to
250 MiB/five minutes/stereo and output is bounded to 720p/30 fps. Audio export
retains the decoded source sample rate and shares the selected compacted timeline
with video. Short fades protect joins. Files/edits survive internal navigation in
the existing account/Space memory cache, clear on account changes and explicit
close, and hold automatic reloads while present/processing. URLs, audio contexts,
workers and codecs are released. This grants no capability to untrusted hosted
webs and sends no imported media to the server, model or paid provider.

Local qualification uses an explicitly synthetic Windows speech/harmonic-vowel
demo, with the reproducible generator and provenance retained. An actual browser
MP4 was shortened from 10.880 s to 7.723 s, retained audio/video, sample rate and
aspect ratio, and had 22.7 ms difference between audio/video ends. It played to
completion, downloaded and re-imported through Cadencia; the second analysis found
no remaining eligible cuts. Invalid input retained the prior project, and demo
cancellation returned to the empty state. See `specs/cadencia/spec.md` for limits.

Focused qualification passed 29 tests, incremental web TypeScript, the actual web
production build, repository structure, architecture and component boundaries.
The scoped UI detector returned no findings; an independent five-capture/source
finish review returned ship, with no material findings. Desktop (1280 x 720) and mobile
(390 x 844) captures were inspected, with no horizontal overflow; per-cut controls
remain usable on mobile. Internal navigation retained a millisecond boundary edit.
The local browser is left on the synthetic demo with four silence cuts applied
and the possible vowel unselected, ready for before/after review.

Real Manu recordings, linguistic/word-boundary accuracy, production promotion,
native installer acceptance and full suites are NOT established by this evidence.


## Unified Apps and hosted static apps — local qualification, 2026-11-11

The Agent Marketplace has one Apps library for static HTML/CSS/JS/assets and
fixed Desktop app launchers; legacy Webs URLs open that same library. Account/Space owners can upload files or a folder, edit encrypted private
source, preview, publish frozen revisions, unpublish, pin and clone a published
site into an independent private draft. Public projections omit account identity.
Published document visits are deduplicated per site/day with rotating HMACs of
the trusted client address and browser; no raw visitor addresses are stored in
the feature's analytics tables. Trends use those visits from the last seven days.

Local PostgreSQL qualification applies the actual additive migrations with a
non-superuser runtime role. It verifies encrypted drafts, missing/foreign tenant
denials, same-user cross-Space denials, current membership, CAS saves/publication,
immutable revisions, independent cloning, scoped pins, public-source projection,
unpublication and visit deduplication. A real local browser verifies Antseed Radar
against the public Antseed indexer, including search, empty results and token
estimates. A multi-file private preview loads relative CSS and JavaScript modules;
browser probes confirm parent-document/storage/worker access is blocked and no
Desktop bridge is present. Both direct serving and iframe previews enforce an
opaque script-only sandbox; the server does not fetch author-selected URLs.

Antseed Radar is a community utility with no personal owner attribution or account
access. Prices are advertised indexer snapshots, not verified routing availability
or purchase quotations; per-unit billing is not presented as token-free service.
Unsaved editor work survives internal navigation in an account/Space-scoped
memory cache, is cleared on account changes, and defers automatic reloads.

The app editor assigns an owned Space Mico to a dedicated task conversation,
reusing normal SSE streaming/recovery, send receipts, approvals and Stop. Its
app_read/app_write tools resolve the actual active run, Mico and thread binding,
recheck membership/archived state and update only the encrypted draft with CAS.
Reassignment and writes share a site lock. Invalid Micos, accounts, Spaces,
stopped runs and revoked bindings fail actual PostgreSQL qualification. A
private preview follows saved draft versions; dirty manual edits are retained
with a visible conflict. Focused UI tests cover both revision refresh and lost
update prevention. App prompt/nonce recovery uses the account-scoped memory
cache and existing reload guard. Desktop and 390px mobile captures were inspected.
The synthetic preview Mico has no model configured: its send correctly rejects
with the model-connection action. An authenticated provider-generated edit has
NOT RUN; no synthetic response is presented as a real model invocation.
API, worker and web production build commands passed locally. The final editor
reconnect check clears transient synchronization warnings after recovery.

This evidence is local and synthetic-account qualification. Production promotion,
public-domain health, installed Desktop acceptance and backend-app hosting are
not established by these checks. Full suites remain paused. See
`specs/hosted-webs/spec.md` for limits and boundaries.

## Conversation responsiveness — published 2026-11-11

The conversation shows a local pending user message before send acknowledgement,
scoped to account/Space/thread. Exact client nonces and acknowledged message
IDs reconcile SSE-first and HTTP-first delivery; matching text is not used.
Rejected sends retain existing draft recovery. Receipt message identity remains
separate from the subscription's event cursor and transcript ordering is retained.
Repeated Send presses are fenced
before React commits. Queue/steering, permissions and model selection are retained.

The authoritative snapshot still reduces every event immediately. Only repeated
progress presentation is coalesced into animation frames; first progress,
structural/terminal events, navigation and streaming preference changes flush
without waiting for a frame. Stable reply-jump callbacks preserve memoized history
rows. Short send/live-reply/control transitions respect reduced motion and do not
replay streamed text on completion or take scroll ownership from a history reader.

Local focused validation passed 285 tests. A browser fixture using the real
Composer and Transcript passes delayed acknowledgement, delivery ordering,
rejection, account/Space/thread isolation, mobile light/dark, reduced motion and
history-scroll checks with synthetic events. In one Windows development-browser
comparison over 123 identical events, immediate presentation requested 123 paints
and frame presentation 64; React profiler render totals were approximately 1,153 ms
and 461 ms. These are controlled UI measurements, not live model latency,
production timing guarantees or installed Desktop qualification. Full suites
remain paused.

Publication is independently verified for main
`76c80e94bad2743ab658c5630c83359fd4c5b818` (PRs #226 and #227), source tree
`81eccb578f6a640402bb16e7b7d26f29957eec52`. The sealed release was built from
`71af232b8e5ee379afc531b1438ad98057c7929c`, whose tree exactly matches integrated
main. [Core remote validation](https://github.com/Mycellios/mycellios/actions/runs/43004483655)
passed typing, 259 changed tests and 12,624 related tests (576 skipped); those
groups overlap. [Workspace/browser and Windows acceptance](https://github.com/Mycellios/mycellios/actions/runs/43004483751)
passed. The final CSS refinement passed
[proportional validation](https://github.com/Mycellios/mycellios/actions/runs/43007995749)
and [browser/Windows acceptance](https://github.com/Mycellios/mycellios/actions/runs/43007995882).
Its ten synthetic browser scenarios include equal live/final heights for formatted
and quoted replies and no completion entrance replay. The last controlled run
requested 59 frame presentations versus 123 immediate presentations for the same
123 events; this remains fixture evidence, not a production latency guarantee.

The actual production-compiled Shell passed an isolated synthetic-session send
probe, including pending feedback before acknowledgement, nonce preservation,
one durable bubble and no JavaScript errors. API/worker/web release builds and
compiled-server startup passed. Production serves web build `20261111104959`;
served JavaScript and executing API/worker bundle hashes match the sealed release.
Public readiness reports healthy without degradation. The prior gateway,
configuration, independent services and published immutable assets are preserved.
There are no new migrations. A verified database backup and prior containers are
retained for rollback. No live model latency or installed Desktop acceptance is
claimed by this delivery.

The review compared the upstream conversation synchronization (v0.9.0)
and the reference app's conversation UI.
The implementation uses existing Mycellios components without a new dependency,
copied reference app implementation or an artificial typewriter backlog. See
`specs/chat-fluidity/spec.md` and `scripts/verify-chat-fluidity.mjs` in the Agent workspace.

## Connector and approval hardening — upstream review, 2026-11-11

The candidate collects explicitly named credentials in local MCP launch arguments
(flags, headers, environment assignments and URL passwords/query tokens) without
changing the arguments passed to the process. These values join existing output,
error and log redaction. Credential-bearing tool names/schemas are omitted;
descriptions are redacted without rewriting schema keywords. This is explicit
credential detection, not arbitrary program or credential-file analysis.

Auto Review accepts one complete flat `pass`/`ask` verdict, optionally JSON-fenced.
Duplicate keys, unknown fields, surrounding text, malformed fields and oversized
replies follow the existing owner-approval fallback. MCP browser authorization
accepts URLs up to 16,384 characters, including appended parameters; resource URL
limits, origin validation and private-network authorization remain unchanged.

Local focused validation passes 224 tests in launch credential, MCP connector,
OAuth, Auto Review and reviewer-factory suites. The regression fixtures cover
launch/discovery/call failures, model-visible outputs and credential-bearing
schemas. They do not qualify a live provider login or installed Desktop update.
Remote typing, integration and publication need their own exact-revision evidence;
full suites remain paused. These independently implemented changes were selected
after reviewing upstream 0.9.0
and the reference app (0.67.1).
Existing ZIP import already accepts missing Unix file types while rejecting links
and devices; no reference app implementation was copied.

Publication is independently recorded for main
`02daa6c03690843fd519f47e9b62e6e8d1f689e7` (PR #222), source tree
`929bb5877f55cbed6380d25728a58ad1b90002b7`. PR run `42996170124` passed
web/API/worker/Desktop typing and 2,436 related tests (308 skipped), plus 142 changed
tests; these sets overlap. Workspace/browser and Windows acceptance passed in
run `42996169567`; post-merge run `42996886076` also passed. The remote Linux
release built API/worker and verified compiled startup. Its archive SHA-256 is
`b77f3a5146a5991602c6766be842e0febe4c18f1203d127311acd66a67840650`.
Production mounts serve the corresponding verified bundles and public readiness
is healthy. Existing environments, frontend and gateway were preserved; gateway
provenance remains its separately qualified earlier revision. No database
migrations were added. The database backup and prior containers are retained
for rollback. This server publication does not update the installed Desktop
or qualify a live provider OAuth login.

## Tailscale private MCP connections — server release, 2026-11-11

Conexiones has personal and company tailnet enrollment, explicit per-Mico network
grants and an MCP network selector. Each user/Space/network uses a separate
userspace device in an optional private Linux gateway. Existing MCP/tool grants
are retained. Discovery, cached-session execution and every private HTTP request
revalidate owner, current membership, network policy and the saved MCP binding.
Company policy cannot be bypassed by labeling its known tailnet personal.
Separate private OAuth origins need explicit per-MCP authorization. Disconnect
closes admission before device cleanup; the gateway never retries uncertain calls.

The source incorporates main `fd83aa53ed7567c0918cd7a90f1f9b2946876d7e`, preserving
its floating-chat, spoken-reply and translation changes. Local focused validation
passes 302 tests across contracts, transport, MCP/OAuth, authenticated API and
deployment settings, plus three gateway protocol tests. Incremental API, worker
and web typing passes. An isolated loopback PostgreSQL instance passes the actual
additive migration, legacy MCP compatibility, network FK and owner/Space RLS
checks. The real network/MCP components pass synthetic browser interactions at
desktop and 390px widths. Synthetic RPCs and MCP emulation are not a live tailnet.

  The Linux gateway Docker build and unprivileged native startup passed in hosted
  CI. Run `42985962400` enrolled two real userspace Tailscale clients in a disposable
  Headscale 0.29.6 network, verified encrypted peer reachability and executed the
  private MCP through the actual Mico connector and isolated PostgreSQL. Network,
  MCP and tool grants, owner/Space isolation, cached-session revocation and company
  policy revocation passed. Both clients ran in separate containers on one hosted
  runner; this is not physical two-host evidence. The migration history applied
  successfully, separately from the focused PostgreSQL RLS qualification.

  Native startup obtained a real official Tailscale device-consent URL. Completed
  Tailscale SaaS browser consent, a full LLM-driven Mico run and a new packaged
  Desktop release are NOT QUALIFIED by these checks. Production publication needs
  its own exact-revision build, deployment/rollback receipts and health checks.
  Full suites remain paused. The older general Compose environment audit reports
missing pre-existing non-Tailscale settings; the focused Tailscale comparison
passes and does not enable global private egress. No release or production
  capability follows from validation alone. See `DEVELOPMENT.md` and
  `specs/tailscale-connections/spec.md`.

Server publication is independently recorded for main
`c63f0aad06f41ba372a2de8281a6c470a0ddcf08` (PR #219), source tree
`45626642bcbcf511c30a5fa3843e11c033d1a3e8`. API, worker and web were built from
that integrated revision; web build `20261111083935` is publicly served. The
private gateway is active without privileges or published ports, with the exact
same source tree as its qualified CI image. Production runtime probes verified
API/worker gateway configuration and access to the new tables with their existing
database role. The additive migration, database backup, retained prior containers,
backend/frontend deployment receipts and health checks passed. The final live
permission matrix is run `42986840658`, including another actual member in the
same Space, no upstream requests on denial and real device logout on revocation.
This server release does not imply an updated installed Desktop renderer; Windows
packaging/publication has its own revision-bound qualification and catalog.
Enrollment uses official device login. It does not implement Grok Bot's
[OAuth Apps onboarding](https://tailscale.com/blog/oauth-apps-ga), which requires
a separately registered Mycellios OAuth App, or its app-specific posture policy.

## Desktop execution diagnostics — source candidate

The Agent source retains bounded reason codes, run/callback phase, native stage
and operation UUID through Desktop interruptions. The existing uncertain-result
retry guard still applies. The native journal records operation/lifecycle metadata
in two rotating files, keeps a session heartbeat marker and offers an explicit
Help / Copy diagnostics action. Chat error Details can copy a safe run diagnostic.
No conversation, command, credential, URL, raw error body or crash dump is included.
This adds no external telemetry transport. See
`specs/desktop-diagnostics/spec.md` for boundaries and qualification.

Offline tests cover broker/stream causes, mocked native relay delivery, rotation,
stalled-disk fallback, privacy, clipboard success/denial and replay fencing.
Physical suspension/crash behavior, installed Desktop activation and production
deployment require separate qualification.

## Desktop-owned Mico execution candidate - 2026-11-07

The local candidate adds account-scoped Desktop execution of the existing Mico
runtime through the authenticated outbound Desktop transport. Account data,
conversations, model credentials, authorization and provider accounting remain
server-owned. Older Desktop clients keep their existing route; a remembered local
executor that goes offline fails explicitly instead of replaying work elsewhere.

Remote focused tests cover the real Pi engine against a fixture provider, the
authenticated API/native-client/host path without a renderer, cancellation,
concurrency, account isolation and restart replay fences. An isolated PostgreSQL
test applies the additive migration and verifies Prisma, tenant RLS and membership
deletion. Agent API, worker, shared web and native Desktop bundles build remotely;
structure, architecture, boundaries and affected incremental types pass.

This is not a deployment or installed-Windows acceptance result. Production has
not received this migration or runtime, and the current account/mobile-to-PC flow
still requires qualification after an authorized release. Full suites and physical
cross-device acceptance have not been run for this candidate.

## Agent production and Windows Desktop 0.3.18 - 2026-11-06

[Desktop 0.3.18](https://github.com/Mycellios/mycellios/releases/tag/desktop-v0.3.18-windows-preview)
is published in all three official desktop catalogs. Production web, API and worker
serve main `a3171d9f348874eaba65d7a9747b42e7e69fa7b9`, tree
`ae6c938c028e83d23ee80eebed564dd4fabacaf6`. The qualified build candidate
`d2d170075fe2d8689db03a80e9e73b1ef9a004e6` has the identical integrated tree.
Public web build `20261106172524` passes readiness and an anonymous
browser check with a working sign-in control. Prior services, downloads and a
database backup are retained; this release adds no database migration.

Windows checks and stages verified updates in the background. Installation still
requires explicit confirmation; the unsigned automatic-install channel stays disabled.
Fedora RPM and Debian DEB installations read the extended catalog entry for their own
package and verify its exact version, byte size and SHA-256 before offering it.
Installation stays the owner's explicit action: the app opens the verified package
with the system installer and never elevates privileges or installs unattended.
AppImages and unpackaged builds keep the manual download path.
Restart now can checkpoint and requeue the same owned Run without waiting for all
native tasks to finish. Saved drafts and fresh owner/session-bound PC grants survive;
uncertain commands require receipt inspection before further mutations. Both direct
and relayed native interruption/reconnect tests retain a real command's receipt
without executing it twice. Windows receipt replacement retries transient sharing
locks within a fixed budget and reports completion only after persistence.

[Proportional CI](https://github.com/Mycellios/mycellios/actions/runs/42261241991),
[Windows/workspace acceptance](https://github.com/Mycellios/mycellios/actions/runs/42261241999),
and the [Windows package/startup qualification](https://github.com/Mycellios/mycellios/actions/runs/42261233374)
passed. The unchanged journal implementation also passed 1,000 concurrent synthetic
Windows admissions in [the isolated probe](https://github.com/Mycellios/mycellios/actions/runs/42257229307).
The public installer and source were downloaded completely and match their hashes;
both catalog and published-release selection offer 0.3.18. Installer SHA-256:
`7fef0fcca53bcb24e883058826d9aff95b31450ecfd21a7a0aeb9fa88e432797`.
Other platform descriptors and previous packages are preserved. Manu's pending
integration PR remains separate from this release.

Qualification did not update the user's existing installed profile, authenticate a
real account, run physical microphone/model inference, validate live OAuth/provider
quota or execute the full suites. A legacy installed updater may still require an
initial official installer before the new native restart control is available.

## Agent workspace reconciliation — source candidate, 2026-11-06

The retained workspace screens are integrated on the current canonical Agent
source: rail/pins, unified Marketplace, routine diagram, workflow canvas, task
inbox, schedule and usage. Existing project conversations, Mico task ownership,
searchable settings, private Apps admission and released Video Studio remain.
Inbox metadata refers to the existing task threads and execution services. Chat
cards retain the paper/stone palette. Production and Desktop qualification is recorded above; the fixture checks below
do not by themselves establish deployment or installation.

Remote Linux qualification passed incremental web/API/worker/Desktop types,
focused tests, web/API builds and an isolated PostgreSQL acceptance: additive
migration, duplicate-start identity, independent tasks, existing task-tab visibility,
archive/send guards, owner/Space isolation and database row-level security.
Real browser controls passed with synthetic RPC fixtures, including workflow
condition saving, stable pin menus, retained task draft, routine canvas, calendar,
usage, Marketplace and help. Desktop and mobile light/dark captures were reviewed.
The browser fixture does not prove full authenticated Shell navigation or real
agent execution. No production database, account or model was used by these checks.

Continuous voice is connected to the owned chat client, existing browser/provider
speech and optional pinned native engines. Real microphone/audio/model inference,
packaged native voice, platform installers, live OAuth/provider quota and full
CI suites are not qualified by this integration. Native release acceptance and
actual publication remain separate gates.

## Apps and private Video Studio — local candidate, 2026-11-05

The owner authorized production availability for the qualified fixed Video Studio.
Its released switch is separate from private-preview admission: unpublished app
bundles remain closed in production, while the built-in retains native account,
Space, PC consent and revision checks. Operator off switches remain available.
The release candidate also retains the concurrent shutdown and isolated-profile
startup-preference repairs. Deployment evidence is distinct from this source state.

The Shell sidebar opens Apps without sending or replacing its chat draft. The
first fixed `mycellios.app/1` bundle is `io.mycellios.video-studio@1.0.0`, admitted
with definition hash `97f5250383f548773a690f72232333c9a324655f6155f165ed3fb499b6b0a293`.
The native driver retains Mycellios account/Space/PC consent and private local
project/media files. Script edits invalidate voice, frames and review; rendering
requires the current revision. Missing tools fail explicitly. Completed script
output is reconciled before resubmission and interrupted work is not replayed.

Local qualification: 71 focused tests and incremental web/Desktop typechecks
pass. Definition/bundle validation passes. Real browser acceptance generated a
six-scene script with the PC's Codex account, six Windows Spanish narrations and
a 720×1280 H264/AAC MP4 lasting 39.691882 seconds (541260 bytes). FFprobe, a full
FFmpeg decode and browser playback passed. A second acceptance used a manually
entered script and checked the corrected desktop width, 390px layout, audio,
video download and project recovery after reload. Synthetic acceptance approval
is not a recorded human artistic/commercial approval. Provider tokens are used
only when actually reported; external provider cost remains unmeasured.

The targeted preview/driver build passes. The private overlay is installed in the
ordinary Windows Desktop 0.3.13, preserving 6991 other packaged files and the host
renderer. The actual account/Space admitted a private test project, generated six
scenes through the PC's Codex session, six narrations and a 37.992698-second
720×1280 H264/AAC MP4 (521842 bytes; SHA-256
`e5dd092d6454739d43e445352824369ddef882b86549cfa69e7158a6608f2fa5`).
Native FFprobe/full-decode validation passed and the installed player advanced.
This was a technical test approval, not human artistic/commercial approval.
The addon browser smoke checks menu/catalog/close and retained draft text against
the preserved host styles. It caught and verified a fix for an unbound development
`process` reference and now asserts that the popup clears the native drag strip,
so its header controls remain reachable. Windows redirected the initial new asset folder into Codex's
private cache; a same-user non-virtualized copy restored the admitted profile path.
The installer now rejects such redirection before replacing the native package.
Local archive, renderer and draft-store backups are retained. The earlier
enterprise-App check used an organization-only endpoint and returned HTTP 404.
Subsequent readback confirms that Mycellios is a personal GitHub account, outside
the enterprise installer, and that the existing Mycellios CLI session already has
repository admin/write access. No new App installation, credential change or
permission expansion is needed. Publication is tracked separately from these
local acceptance results.
Full CI, platform installers, Cloud execution, public catalog/votes, shared project
sync, generated illustrations/music and social publishing were NOT RUN or are
not implemented in this first private version.

Updated: 2026-11-05 (projects and parallel conversations candidate; local verification, no publication).


<!-- Local evidence does not by itself promote a public installer or backend. -->

## Projects with parallel conversations — local candidate

Based on `6420234cb718fa3db56b082cbc5bd8cbe5829562`. The shared Agent sidebar
can group several independent task conversations under an optional project,
using existing Micos. Ordinary chats, model credentials and credit balances are
unchanged. The existing transcript, composer and adjacent review panel are reused.
Project names are owner/Space scoped; repository choices remain native-only.

Native admission prepares one detached Git worktree per conversation, preserving
the source repository and its dirty files. Team Desktop project runs use distinct
conversation lease keys only after proving the owned native binding; each single
conversation retains its execution fence. Shared screen/browser tools are blocked.
Stop and crash cleanup retain the exact project/run destination. Preview startup
keeps its task route and does not reassign the whole Mico to a different computer.

Demonstrated locally: 50 focused tests across 11 files, followed by 21 preview and
auxiliary-preparation tests and 24 worker/native teardown/wakeup tests. Counts
overlap and must not be added together. Real Git worktrees preserve dirty source
files; native command fixtures exercise independent folders and targeted Stop.
The browser fixture passed creation, two conversations on one Mico, draft
separation, ordinary-chat return, light/dark and desktop/mobile overflow checks.
Incremental web/API/Desktop/adapters typechecks passed, including the final
cleanup and preview-route refinements. A deterministic two-process fixture
confirmed targeted Stop while the other process continued, and real worktree
checkout/read passed with a deeply nested tracked file on Windows.

An isolated PostgreSQL fixture passed the actual additive project migration,
concurrent/idempotent thread creation, two accepted task runs, original-chat
preservation, API ownership denial and real non-superuser RLS read/write denial.
The extended per-conversation worker-lease acceptance also passed: distinct
conversations acquire independent leases, a competing run in the same
conversation is refused, and releasing one preserves the other's fence.
The final root architecture check passed. Repository
structure reports a pre-existing canonical-doc mismatch: `docs/images` is tracked
in the base but omitted from the canonical directory list; it was not deleted or
hidden to make this candidate pass.

The subsequent opt-in Electron qualification passed with the real remote
`openai-codex/gpt-6.1-sol` model on 2026-11-05. One Mico's two project conversations
modified `add.mjs` and `tidy.mjs` in distinct native Git worktrees. Both unchanged
Node tests exited 0. Independent test PIDs 40056 and 1640 reached a shared barrier
at 17:49:48.957 UTC, proving simultaneous test execution; this is not a throughput
benchmark. Both model runs completed, with observed provider usage. The source
repository, its uncommitted owner file and the other conversation's implementation
were preserved. The private database passed UTF8 storage and a Unicode round trip.

That qualification exposed and corrected a Windows output-pipe crash and the
ordinary Team `bots/<mico>` path prefix leaking into native project commands/files.
Output disconnection now leaves the durable command outcome unknown without
replaying it. The cold native connection resolves its provider read-only before
checking the exact owned worktree binding. Follow-up focused verification passed
12 command/journal/process tests (one platform-specific case skipped), then 16
path/isolation/admission tests, plus incremental adapters typing and a real native
Desktop bundle build. These counts exclude earlier overlapping suites.

Receipts, model messages, terminal events, separate test process timings and the
Desktop capture are retained under
`outputs/project-conversations-local-20261105/real-desktop-1850/` in the local
development repository. Usage prices there are catalog estimates, not a billed
charge. The model ran remotely through the existing subscription; no model
inference ran on PC-DANI. No production API/database, real customer account or
public installer was used or changed. Native consent was preauthorized only in
the isolated test profile, so its live permission dialog remains outside this
qualification. No commit, push or deployment was performed.

## Mico task and routine isolation candidate

The local candidate adds task tabs to the shared web/PWA/Desktop renderer with
separate RPC scope, caches and drafts. Routine cron, Test, webhook and GitHub paths
allocate owned private conversations by default and preserve explicit targets and
old history. Event fanout retains each routine's model. New routing receipts and
Run identities prevent new routine deliveries from replaying after clearing chat
or changing recipients. Raw webhooks retain their previous deduplication limits.

Focused local tests cover task transport, notifications, routine history and
scheduled/event execution. Incremental web/API/adapters/native-mobile typechecks
passed. `scripts/verify-routine-isolation-db.ts` passed nine real loopback PostgreSQL
checks, including the actual additive migration, concurrent preparation, event
replay, legacy history, timer adoption and RLS owner/Space read/write denial.
Its accounts and prompts are synthetic; no production database or model was used.

Routine screen exclusion is enforced in tool offering and execution, while actual
computer resource leases remain. Private voice calls are disabled until scoped.
Private-task push on the separate native client offers its exact web conversation;
it does not silently load the primary chat. Real phone and installed-app validation
have not run. Native executable discovery and safe provider refusal classification
have focused local tests; missing provider usage remains unknown.

The reference app v0.61.0 review covers all 119 supplied changelog entries against main
`dd91e477`. The baseline comparison found 14 present, 55 partial, 17 absent, 21
not applicable and 12 in other work in progress. Those counts do not include this
uncommitted candidate and do not mean complete reference app parity. Workflows and live
voice work owned by other agents were preserved. The reference app's PolyForm Noncommercial
source was read as reference; this candidate contains independent implementations.
No new candidate, migration or installer has been published or deployed.

## Integration profile owner repair — 2026-11-04

A live, read-only diagnostic reproduced `ExternalProxy_UserIdRequired` while
the connection was active: the pinned high-level SDK omitted the acting user on
its profile proxy request. The same exact authorization returned a profile with
username/name when the public API client sent the matching owner. No credentials
or profile values were recorded, no account was reconnected and project owner
verification was retained.

The local repair uses the public client, forwards the server actor's user ID and
exact connection, and disables automatic retries. A regression observes the
actual installed SDK's serialized HTTP request, preserving the existing offline
ownership, cancellation, cache and safe projection checks. The configured-provider wrapper also forwards the new identity operation,
including credential rotation; the previous wrapper omitted it. The 118 affected
offline tests, application types, API/web builds and root
structure/documentation/format/architecture/boundary/type checks pass. A separate
read-only production-record probe confirmed exact ownership and a successful
profile response without recording the identity. An update announcement is
prepared; this repair still requires normal PR integration and release proof
before it is described as deployed.


## Durable Mico work and Windows command recovery - local candidate, 2026-11-04

The integrated `codex/resilient-work-release-20261104` candidate adds persistent parent/child
work, expected results, dependencies, scoped resource reservations and a durable return
to the parent Mico. Existing Micos, models and permissions remain the execution route.
Private delegated work and ownership transfers use separate task conversations; earlier
runs retain their original history. Revisioned pause/resume/reassignment and composer Stop
use a persistent exact-run teardown outbox before replacement work is admitted. Plans
and bounded continuation counters are stored under the active execution fence.

Native commands have stable identities and bounded, redacted receipts. An HTTP observer
disconnect does not relaunch the command. Recorded results can be read after reconnect or
host restart; a crashed host without an exit leaves an unknown outcome, never success.
Windows execution retains owned Job Objects, explicit cancellation and bounded deadlines.
This does not promise process survival through a PC reboot or automatic resolution of
every uncertain external effect. The reference app d3ec956 is a behavior reference, not imported code.

Local qualification: 518 focused tests in 25 files pass; Prisma generation, incremental
adapter/API/worker typechecks and real API/worker/Desktop bundles pass. Synthetic local
PostgreSQL acceptance applies the additive migration and checks duplicate admission,
dependency/resource contention, missed publication and restart, parent return, scope/fence
refusal, persistent teardown and independent conversations after reassignment. Native
fixtures use real Windows processes, HTTP disconnect, host crash, timeout and exact-run
cancellation. No production database, live model provider, installed-app session or
multi-computer deployment was exercised. Full CI and installer packaging were not run
under the temporary agility policy. This is source qualification, not an installed or
deployed release.

Design: `specs/agent-resilient-work/spec.md`. Reproduce through the shared scheduler with
`src/agent/scripts/verify-resilient-work.ps1`; evidence is in the isolated workspace's
`src/agent/outputs/resilient-work/checks.json` and associated logs.
## Integration account identities — 2026-11-04

Local candidate starts from fetched canonical main
`7337e761ce16ccbf45ee38213092c9dea36c944e`. The selected integration detail
reads an exact owned active authorization's public profile label, separately from
its editable alias. Pending attempts have their own disclosure and cancellation;
individual disconnection preserves other accounts. Missing profile information
is shown as unavailable, never inferred from a generic provider name or another
account. The dialogue fits its content, respects safe viewport insets and uses the
existing thirteen translated catalogs. The update announcement is prepared.

The provider lookup is read-only, bounded and cached per user, Space and exact
authorization. Only public identity labels reach the client. The API re-reads the
owned records after lookup so a concurrent revoke/reconnect cannot resurrect or
mislabel a grant. The additive optional contract needs no database migration.

One hundred ten focused offline tests pass, including provider projection,
ownership, pagination/cache separation, revoke/reconnect races, catalog behavior,
chat cards and update announcements. Web/API/Desktop typechecks and web/API
builds pass. Four browser tests render the actual integration component and
Spanish catalog at 1440/768/390 pixels, covering external-browser authorization,
safe provider errors, separate account identities and pending cancellation.
Screenshots use invented fixture accounts, not production identities. Root
structure, documentation, format, UI-kit, component boundaries, architecture and
TypeScript checks pass. This is local evidence; no live provider authorization,
physical device acceptance, native installer or production deployment is claimed.
Standalone contracts/adapters typechecks additionally report errors in unchanged
test imports, mock types and the adapter rootDir boundary. Those wider checks
are not qualified by this change; the application and adapter-kit checks above
remain separate evidence.

Publication will require both API and web artifacts from the integrated main SHA.


- Agent contribution sidebar (local candidate): missing translated labels are
  present in all thirteen catalogs. An existing unreadable installation offers
  explicit verification; successful verification never starts compute, including
  when another process has already repaired its public descriptor. Retry refreshes
  observations instead of replaying rejected or uncertain commands. Fifty-five
  focused UI/catalog, announcement, native-runtime and account-adapter tests pass;
  web typecheck/build pass. Browser fixtures exercise the production component and
  compiled Spanish catalog without a real account or contribution activity. The
  companion Spanish patch still applies cleanly. The announcement is prepared for
  the next web build; this candidate has not been published.

## Local project preview and integrated release candidate — 2026-11-02

The generic Browser beside a chat now owns project Play/Stop, service profiles,
element selection and editable annotation drafts. First-time configuration uses
an auxiliary project preparation run; its instructions, narration and result do
not become main-chat messages. No Mycellios-specific development shortcut is used.

Installed Windows acceptance exercised Stop → Play twice with the local API,
PostgreSQL and Vite preview at `http://127.0.0.1:5192/app`. Registration, login,
space read/update, sign-out, anonymous rejection and persistence after restart
passed with a fixture account. Stop closed the owned API/readiness/Vite/database
ports and process tree while retaining an unrelated preview. The main chat's ten
user messages and raw sequence 33 were unchanged; the three auxiliary preparation
runs remained separate. Local data and credentials stay outside source control.
This demonstrates local application behavior, not live model/provider inference.

The production candidate integrates current canonical main, the published Apple
Silicon route, and recovered sources verified against the serving coordinator and
Agent bundles. Native PostgreSQL repairs, contribution funding, OAuth fences,
request deadlines, capacity reservations and heartbeat arrival handling are kept.
Native and Agent have separate npm graphs and compiler/release evidence. Focused
local types, native packaging and affected integration cases pass; full-suite,
artifact and deployment evidence must be recorded before calling this release live.


## Historical local Desktop development window — 2026-11-01

An earlier local Windows preview offered General / Advanced / Open development.
It opens a separate sandboxed window with a loopback Vite server, an explicit
development/real-account label and the existing account session for API requests.
No API, worker, database, new host grant or public release is started by this action.
Only UI source updates live; native host changes still require rebuilding/restarting.

Eleven focused cases passed locally (including the subsequently rechecked native
boundary/lifecycle cases), as did scoped incremental types and the stable frontend
build. Real installed checks opened both windows, recovered the account without
another login, closed development and observed its child server stop while stable
remained open. Reopening development worked without restarting stable. An actual
CSS change was then applied/reverted in the installed window through Vite HMR;
the renderer logged a CSS hot update without another document load. Temporary
probe code was removed. The initial stylesheet requires explicit `?direct` delivery
through the credential-free asset proxy. Evidence is under
`src/agent/outputs/desktop-development-20261101`.

This is a local installation only, with recoverable native/frontend predecessors.
The blockers recorded with that earlier checkout are superseded by the integrated
candidate checks above. This historical evidence does not qualify a public release.


## Shared Agent visual qualification — 2026-10-31

Local source corrections bound long select values and menus, prevent shared dialog
headings from overlapping their close controls, fit the sign-in heading on narrow
screens and retain technical computer setup under a closed disclosure. Artifact
cards now respect containers narrower than their preferred minimum.

Actual shared React components were rendered with offline account fixtures across
ten settings/integration surfaces at 360/768/1280 pixels, with additional 320-pixel,
keyboard, expanded-form, chat-card and locale/theme cases. The final browser run
passed 65 checks; 175 affected component tests, incremental TypeScript, the frontend
build and repository structure check passed locally. The source design detector
reported no findings on the changed UI files. Evidence and isolated dependency
mapping are in `src/agent/outputs/visual-audit-20261031`.

These are local Chrome/emulated viewport checks, not physical phone tests or a
live-account/backend qualification. No account mutations, inference, installer
update or production deployment was performed for this visual change.

## Simple Desktop startup and recovery candidate — 2026-10-31

Normal startup opens the existing Mycellios account route directly. A damaged
saved preference no longer opens server setup or starts a local stack. Explicit
valid self-hosted configurations retain their validation and ownership checks.
Connection failure shows a light recovery surface with Retry/Close; server
configuration stays folded under Advanced. Retry is restricted to the native-owned
failed target and does not save configuration, clear cookies or replay tasks.

Sixty affected tests passed locally; three filesystem tests were skipped on
Windows. Focused incremental native TypeScript checking passed after supplying
the actual workspace/dependency paths. Real Windows Electron fixtures qualified
offline recovery, duplicate retry coalescing, recovery after the service returned,
close while offline, preserved test-profile storage across reopening and the
normal first-party login in the same visible window. Local Geist loading was
verified under the recovery page's real CSP. These anonymous fixtures did not
sign into the user's account or perform inference.

The prepared native patch is
`4d9df5e23eb5ded8e2466bbc6fcec1ab1ae68360fd8a1d75853eee874003f23f`.
It changes only the native entry point and four setup assets, adding the
self-hosted font, while retaining the previous package and unrelated files.
After Windows was unlocked, the application was closed normally and this native
patch was applied locally. The real account and Micos returned directly, without
server setup or sign-in, including a second normal close/reopen. The displayed
balance remained 0.954188 Credits with Promo separately identified. Native caption
controls stayed visible. The profile, runtime and public services were preserved;
no inference was requested. This local native patch does not install the later
visual frontend candidate. Receipts are `local-update.json` and
`local-account-verified.json` in the qualification directory. Installer preparation
and its separate qualification receipts are under
`src/agent/outputs/desktop-startup-20261031`. No new installer is published by
this source/local preparation; the earlier public 0.3.9 downloads remain active.

The unsigned Windows 0.3.10 installer is prepared with SHA-256
`55615f70ebcd10b5adbb9bb5185d50d97937f7ad2605a423d8041f10dca9f38b`.
Its actual packaged executable passed the same startup/recovery/reopening cases;
payload checks matched all changed native assets, the pinned 0.2.95 runtime and
the already-qualified shared frontend. Its packaged ASAR is
`091ab23a5b09ffccafafc16a454fe905b56c41523edd393eb058272b18783014`.
This is packaging and packaged-executable proof, not a clean Windows installation,
an upgrade of the user's installation or a new Linux/macOS qualification.
Repository structure verification passed. No commit, push or publication occurred.

## Unified Agent typography — 2026-10-31

Agent body text, display headings, wordmarks, startup and first-party account
forms now share self-hosted Geist Variable. The login's Georgia shorthand and
the Agent's Fraunces/Georgia display override were removed. Registration and
sign-in retain their existing authentication JavaScript byte for byte; the
central login changes only its content-addressed stylesheet reference. Its CSP
adds same-origin fonts, retaining all other restrictions.

Frontend build `20261031130004`, immutable patch
`8484f35664205f67588fd3c4c65aab44ad9d67748aad3cc622ce56274d3a9a4f`,
was qualified against fetched main `1a45f32d6deb5149fb8f7490c918b8285a622d4b`
and the prior qualified source. Source snapshot SHA-256 is
`a2c18da382ce48fd011db1140480c1c59b5ebe0dbade93a5eb75b8cdc4574dd5`.
Twenty-three affected identity tests, scoped incremental types and the complete
frontend build passed locally. Isolated browser fixtures verified the actual
custom font used by Chromium, registration/sign-in switching and no overflow at
320, 390, 768 and 1440 pixels. Initial fixture failures involved its manifest,
deployment base and asset policy; they were corrected before qualification.

Private Nginx and public HTTPS checks verified immutable HTML/assets, font hashes,
unchanged identity JavaScript, retained legacy assets and PWA scope. The public
login was also visually inspected. API, workers, database, financial records and
model services were not replaced, restarted or invoked.

The local Windows native artifact remains
`1e4f0559a2fdc822e2913c4877817b5ebfa2afb9eaa7510050bdca8f1ac709bf`.
Its compact transparent caption overlay replaces the earlier full-width strip;
the shared frontend reserves space beside the sidebar actions. The real profile
initially failed startup with its local-renderer override enabled. Archiving
only that preference and using the identical published frontend allowed Desktop
to reopen its existing account, Micos and **0.954188 Credits** with separate Promo,
without a credential prompt. The local override remains disabled; its successful
anonymous loading probe is not proof of authenticated OAuth compatibility.
Public native installers were not replaced. Receipts and screenshots are under
`src/agent/outputs/typography-consistency-20261031`.

## Persistent Desktop control strip — 2026-10-31

The initially qualified local Windows Desktop 0.3.9 application used the requested red/yellow/green
controls without the Windows title bar. A sandboxed local WebContentsView owns
the strip independently of the navigable Agent/login page, with a separate
32-pixel layout area. Its IPC accepts only its own local main frame and the
three caption actions; no account, project, shell or runtime capabilities are
exposed by that view. Existing macOS traffic lights are retained by source.

Thirty-two focused tests and scoped incremental TypeScript passed. A real Windows
fixture qualified navigation, page DOM replacement, resizing, minimize,
maximize/restore and close. The installed executable then passed minimize,
maximize/restore and close on the actual first-party HTTPS login in a separate
anonymous profile. The initial test harness expected an intermediate login
button; it was corrected to accept the existing direct same-window OAuth route.
No product authentication behavior changed.

The regular real-account profile reopened without another credential prompt and
visibly retained its Micos and **0.954188 Credits** with separate Promo. No new
account sign-in was performed in the anonymous test profile. The runtime, user
profile and public services were not modified. That initial native artifact was
`e028a6ec1b1af3f78842bb1ea17da8a21e95b674af0c26ab82cb985e79724be6`;
5,616 existing package files are preserved, with one native entry-point change
and four new local strip assets. The public Windows/Linux installers remain
unchanged. Receipts and the native-window login screenshot are under
`src/agent/outputs/persistent-chrome-20261031`.

## Agent balance recovery and window controls — 2026-10-31

Production frontend build `20261031122612`, immutable patch
`8a495031a359a5eca67c4ecdcd1ad876b76766a725468887ef44dee40c3b8a5e`,
supersedes the terminology build below. Fetched main remained
`1a45f32d6deb5149fb8f7490c918b8285a622d4b`; the exact published source snapshot
is `7cc014f0b33e3e9f4cc9c8609a08b6533f81fe46a97d907dd2d26628aa30dea7`.
No commit, push, backend update or financial mutation occurred.

Credit reads now retry transient failures serially, retain an explicitly stale
last verified amount only for the same owner, and clear it on access/identity
changes or authoritative null. Local focused checks, scoped incremental types,
the full frontend build and responsive initial-failure-recovery fixtures passed.
Full-Shell transitive type errors were independently reproduced in the previous
published source and remain recorded, not claimed passing. Private Nginx and
public HTTPS checks verified exact application bytes, translated catalogs,
PWA scope, retained legacy assets, downloads and AntSeed authorization boundaries.
The API, workers, database and model services were not replaced or restarted.

The central login and Agent wordmark now display **Mycellios**. Login promotion
changes exactly the compiled brand text and its content-addressed asset reference;
authentication behavior and the existing assets are retained.

The real signed-in account recovered and displayed **0.954188 Credits**, with
separate Promo, in browser and installed Windows Desktop observations before this
frontend promotion. Post-promotion public bytes were checked; a fresh interactive
account check was not completed because computer control was stopped.

The initial Windows/Linux fallback retained native window frames across login
navigation and renderer failures; the custom strip above supersedes it. That
narrow local Windows 0.3.9 update changed only native window
options and its preload capability, retaining 5,615 other packaged files, profile
and runtime. Native caption controls and the existing account were visibly observed.
The final native close-click check was interrupted; it is not reported passing.
The public 0.3.9 installers have **not** been replaced with this native fix.

Receipts are under `src/agent/outputs/credit-balance-recovery-20261031` and
`src/agent/outputs/native-chrome-20261031`.

## Agent terminology publication — 2026-10-31

Production Agent build `20261031115929` uses Credits (Créditos in Spanish) for
the internal balance and Mico/Micos for user agents. Spore names the separate
official token; this release does not activate the token or change balances.
The paid-credit conversion remains 10 USD = 10 Credits, with integer micro-unit
precision and promotional attribution retained. There were no financial writes,
schema migrations, model calls or saved-history changes in this publication.

The immutable frontend patch is
`651ab5019b216f41ed2d0c832c4df68869c57467e19d8456141849bde3f38c7d`,
qualified against fetched main `1a45f32d6deb5149fb8f7490c918b8285a622d4b`
and the exact published frontend source. Sixty affected tests, scoped incremental
types, a local build, English/Spanish responsive fixtures and eight route-safety
tests passed. Private Nginx qualification and public HTTPS checks verified the
new HTML/assets, translated catalogs, legacy asset delivery, PWA scope, Desktop
downloads and unchanged AntSeed authorization requirements. The existing
Cloudflare analytics injection is retained.

Docker was unresponsive under host I/O pressure. The publication therefore uses
immutable files in the existing read-only frontend mount and a gracefully reloaded
Nginx configuration; the API, workers, database, old web service and model services
were not replaced or restarted. The active Nginx configuration and release receipt,
not the old web container label alone, identify the served frontend revision.

A real signed-in browser verified Créditos, Nuevo Mico and the Desktop link.
The account lookup currently returns unavailable, so the sidebar shows an em dash.
The numeric production balance was **not** reverified; no zero or cached amount
was substituted. Receipts and screenshots are under
`src/agent/outputs/credits-micos-release-20261031`.

## Desktop preview publication — 2026-10-31

Mycellios Desktop 0.3.9 is published for Windows x64 (EXE) and Debian/Ubuntu
x64 (DEB) at https://www.mycellios.com/downloads/desktop, with the bundled
runtime 0.2.95. The separate headless runtime catalog and platform downloads
remain unchanged. macOS Desktop is deferred. Preview upgrades are manual;
unsigned automatic updates are disabled.

The public files match the qualified installers. Windows clean installation
and removal were exercised in Windows Sandbox; the 0.3.8-to-0.3.9 upgrade
retained its profile and project fixture. Reinstalling the public 0.3.9 EXE
also retained the existing real account, preferences and native identity;
reloading and restarting Desktop required no new login. Linux install,
reinstall, removal and profile retention passed in an isolated Debian
container, with a later packaged GUI/session test using Xvfb and an isolated
identity fixture. This is not physical Linux GPU or production-account
sign-in evidence.

Publication identity:
`8cf6e5ab48eae736dace45d69e497038926c77c48e5430b3fc8fe17ba514a16d`.
The source archive records the canonical repository, source inputs and native
bundle reproduction against main `1a45f32d6deb5149fb8f7490c918b8285a622d4b`.
Local campaign receipts are under `outputs/desktop-publication-20261031`;
earlier installer and platform receipts are under
`src/agent/outputs/desktop-linux-20261030` and
`src/agent/outputs/desktop-platforms-20261031`.

Publication adds a read-only download service and narrowly scoped ingress
routes. Coordinator, Agent API/worker/frontend, AntSeed and GPU reservations
kept their running images and start times. PC-DANI ran no inference.

The subsequent download-page simplification uses publication
`3c8264913b971d1b3fe0e5719084fab6cbb811bc68923c119b1214d5f44f2b0d`,
with the same installer hashes and additive source/asset URLs. Local desktop,
320/390-pixel mobile, keyboard disclosure and error-retry checks passed;
receipts live under `outputs/desktop-downloads-simple-20261031`.

## Implemented and connected

- model profiling, certified adapters and contiguous range planning;
- deterministic runtime manifests and launch descriptions;
- local and authenticated HTTP launch agents;
- staged startup, readiness, canary, registration and cleanup;
- streaming API and persistent runtime transport;
- direct-channel selection with bounded relay fallback;
- recovery orchestration and execution traces;
- commit-first activation-integrity sketches with a Torch-free control-plane
  verifier and optional binding inside signed physical receipts;
- physical campaign, evidence import and gate-report tooling.

## Verified in automated or single-host runs

- Intel x64 and Apple Silicon arm64 Desktop 0.3.9 previews for macOS 13 or newer
  are published at [Desktop downloads](https://www.mycellios.com/downloads/desktop).
  The [native qualification](https://github.com/Mycellios/mycellios/actions/runs/41481786116)
  passes on both architectures: two launches, central sign-in UI, renderer
  isolation and strict deep signature verification inside the final read-only DMG.
  Native/source candidate: `553948e3bb169d041fb0e1ddd08b499e2a78b390`;
  download revision: `desktop-macs-3b26d8ddb81345db`, based on main
  `2e7e9205438ccf53e4bcc990afc7ae920b587c73`. Previous platform artifacts and
  Windows 0.3.10 remain available; no account service or database was replaced.
  Ad-hoc signatures establish integrity only: no Developer ID or notarization,
  manual first-open approval and updates. Browser-download acceptance and real
  account use on the owner's physical Mac remain unverified. Only Apple Silicon
  includes the existing 0.2.95 contribution runtime, installed in CI without
  enrolling an account. Intel contribution and physical Mac inference are not
  qualified. The default two-package catalog remains byte-identical; the legacy
  ARM opt-in and new all-Mac opt-in contain three and four packages respectively.
  Complete public HTTPS downloads of both DMGs and their corresponding source
  match the published SHA-256 values. The actual public page passes browser checks
  at 1280, 390 and 320 pixels, with folded installation details and all five
  platform links available.
- Fedora Desktop packaging has focused RPM integrity/dependency tests and
  isolated user-namespace tests of runtime extraction, enrollment invocation,
  hash rejection and preservation of existing installations. These tests use
  synthetic enrollment payloads; they do not establish real account enrollment
  or multi-host inference. See the Fedora build route in `DEVELOPMENT.md`.
- Fedora RPM revision 2 has isolated ASAR retention tests and window-option
  tests covering Linux native frames, packaged window icons and preservation
  of Windows/macOS options. These tests do not replace visual validation in
  a real desktop session after restarting the application.
- selective Llama and Qwen-family pipelines;
- real subprocesses and sockets on one host;
- CPU pipeline parity and greedy kill-and-resume recovery;
- local direct/relay transport behavior and rejection paths;
- tensor/expert cell contracts and supported CPU fixtures;
- coordinator, worker, activation, security and packaging policies.

The normal test suite validates software behavior. Opt-in physical tests are
skipped when their required model, GPU or host environment is unavailable.

## Economic and token status

The source includes usage-based pricing and an internal ledger that allocates
contributor credits from execution and contribution evidence. Each settlement
is balanced and produces a signed receipt bound to its job, pricing policy and
evidence. The readiness contract defines internal compute credits as
non-monetary, non-transferable and non-withdrawable.

The public-token readiness state is disabled and has no network selected. It
allows only `no_go` or `eligible_for_spec`; no public Mycellios token or
on-chain contributor settlement is active. Optional stablecoin billing
adapters are a separate inbound-payment path and do not change this boundary.

Any future token decision remains gated on demonstrated need and evidence for
legal, accounting, security, governance, smart-contract and liquidity readiness.
The repository does not commit to a chain, token supply or launch date.

The local development gate enrolls signed workers in its temporary coordinator
database. Its two workers are logical processes on one computer. Cleanup
deadlines remain active until completion and cleanup failures return nonzero.

Activation checkpoint capture/restore retains an owner-only Unix socket on
POSIX. The local candidate adds authenticated loopback control on Windows,
using a signed endpoint descriptor and a per-launch secret. Focused Windows
tests exercised a real TypeScript/Python capture/restore round trip. This
establishes the local control path, not remote recovery after losing a machine.
Windows configuration writes flush the payload before atomic rename;
directory fsync is available only on POSIX.

## Public-quality validation

These changes were validated locally against public main `0e3347f`. Publishing
the source does not establish deployment or physical-host evidence. The
comparison and improvement plan are in
[`ROADMAP.md`](ROADMAP.md), with exact external revisions and source provenance
in [`THIRD_PARTY.md`](../THIRD_PARTY.md).

The changes prevent cross-account session access and retain retry protection
for new and pre-update requests. They cancel work while waiting for capacity or
reading an SSE stream, reject late worker starts and prevent activation during
shutdown. The interface retains drafts and partial
answers, distinguishes intentional stop from failure, preserves selected models
when availability changes, and keeps coordinator connectivity separate from
inference capacity. Studio draft persistence, publication versioning, hot reload
and narrow-screen layout have regression coverage.

The strict Python suite passes: 1079 tests run, 1061 passed, 18 skipped, no
failures or errors. Rank entrypoints no longer import the dense model loader
solely for type annotations. Checkpoint requests still queued after timeout,
disconnect or shutdown cannot mutate stage state later. The CPU collective
fixture keeps its rendezvous port bound throughout process startup, removing
the observed Windows address-in-use race without relaxing parity or timeouts.
An additional Unix-only transport case is skipped on Windows; the original
platform/model prerequisite skips remain separate from passing evidence.
An additional focused checkpoint run passes 16 cases with one Unix-only skip.
It reproduces and fixes slow fragmented input monopolizing the serial control
listener: one 30-second deadline starts at accept and includes framing, queueing
and response. Both unauthenticated slow headers and authenticated slow payloads
expire, after which the same server accepts a legitimate capture.

The complete JavaScript suite passes: 274 test files and 1872 tests passed, with
6 files and 20 tests skipped for their declared prerequisites. The final run
includes the launcher and legacy-idempotency changes. Subsequent package
corrections pass six release-policy tests and ten registry/catalog tests.

Release staging exposed requirements for two optional service files absent from
the public checkout. It now requires the two repository-owned native policies,
and tests copy the real deployment files instead of inventing empty fixtures.
The storage policy now uses the node-update directory variable consumed by the
runtime. Installed adapter metadata resolves from the package, independently
of an external importer's entrypoint or working directory. Optional Content Hub
and Supabase configuration remain available through their existing settings.
No deployed configuration or stored data was migrated during these checks.

The final production build and sealed coordinator staging pass. Fresh child
processes resolve only staged dependencies, serve the staged landing/mobile
assets, expose loopback health with the matching build identity, and exit with
their listeners closed. Both the server library and actual coordinator CLI
entrypoint are exercised. On Windows the CLI check invokes its installed
SIGTERM handler; it does not claim a physical operating-system signal test.

The native development gate completed real CPU inference through two signed
logical workers and two stages on this computer, with matching canary/routed
output and drained resources. Browser checks covered home, chat and Studio at
desktop/narrow widths, including light/dark cancellation, partial errors,
unavailable capacity and draft persistence against an isolated API fixture.
Neither the fixture nor the native local run is evidence of two physical hosts.
The complete npm dependency audit reported zero known vulnerabilities.

## Not yet demonstrated by committed evidence

- a signed receipt for an inference route spanning two physical computers
  (an unsigned measured CPU run is recorded above);
- a model that requires the combined memory of several hosts;
- GPU tensor or expert parallelism across machines;
- remote recovery after physically losing a stage;
- P50/P95 latency and sustained throughput on residential LAN/WAN;
- a reproducible comparison showing that Mycellios outperforms another system.
- activation-integrity enforcement using a distinct trusted recompute stage on
  a physical route (the contract exists, but no such receipt is committed).

## Evidence policy

A physical claim is accepted only when the artifact records at least:

- commit/build and model artifact identities;
- distinct machine identities and assigned layer ranges;
- transport mode and directed link measurements;
- exact canary/parity result;
- TTFT, TPOT, tokens per second and peak memory;
- process cleanup, plus the outcome of an intentional failure when recovery is
  claimed.

Existing files in `benchmarks/` are retained local/loopback evidence. They are
useful regression baselines, but none proves a two-computer route.

## Benchmark taxonomy

Physical reports separate control overhead, process startup, model loading,
activation transfer, TTFT, TPOT, sustained tokens/s, peak memory, cleanup and
recovery. Every result is bound to an exact source/build, operating systems,
hardware and drivers, model revision, assigned ranges, topology and transport.
An optimization comparison uses the same model and topology on both sides and
must retain output parity; loopback measurements cannot establish a multi-host
performance claim.

## Next gate

Turn the measured two-computer run into a signed receipt using
[`TWO_HOST_QUICKSTART.md`](TWO_HOST_QUICKSTART.md), with the link measured in
both directions and both hosts on mains power. Do not add a new engine or a
new product surface before that receipt or a concrete missing capability
found by these runs.

## Optional speech replicas

The implementation adds a native Kokoro replica adapter to the existing Mycellios
worker/scheduler/chat route. Its artifact-pinned loopback runtime returns bounded
PCM16 WAV in a versioned JSON chat-content envelope. Input usage is a real
cl100k_base text count; audio bytes are not billed as output text tokens.

An isolated Linux CPU run produced real speech through an authenticated
Mycellios worker and the unmodified AntSeed openai provider and secure P2P SDK
(@antseed/node 0.2.147, provider-openai 0.2.52). One sample delivered 3.85 seconds
of audio in 2312 ms, with 17 input tokens and zero output tokens. The receipt and
audio are local runtime artifacts, not committed physical-network evidence.

The coordinator was subsequently promoted from the exact verified immutable
image eb595a4bf825427e1acc0c0edc06317a4f65c7f0f21e5c4c58ca9c4547b15506,
serving revision 54506128fc3bac6137ed17a8add164f8ba56f359 as version 0.2.120.
Its operator overlay retained 321 unrelated production JavaScript modules byte
for byte; the existing physical node connections and persistence were checked.
The exact image also passed isolated real Kokoro delivery through AntSeed.

On 2026-10-18, three owned Windows PCs redeemed separate account-confirmed
one-shot grants and connected their speech replicas. Their LocalService services
use the existing CPU interpreter plus isolated optional dependencies, two CPU
threads and one concurrent request per replica. Each produced real loopback WAV;
the production coordinator then completed three concurrent speech API requests.
All three replicas had completed production jobs and remained connected.

The standalone CLI release is based on integrated main
e010d317cd462057791c10e2cae9b7ada8fe4677, with worker version 0.2.121 and
source ID e5069c8f5e4acbbc8e7a2949e51b0a8b09707a067cd5123178182b220ced0a8c.
Its operator artifact retained 327 unrelated JavaScript modules; the exact
compiled CLI passed account enrollment and completion against the preserved
production admission boundary before promotion.

The existing public AntSeed seller subsequently advertised mycellios-kokoro-es
through its unmodified openai provider, pointing to the authenticated public
Mycellios API. An actual AntSeed gateway request returned job
job_9be630d1ea5b4789844c705824279996, also recorded as completed by the production
coordinator on the physical HP replica. The verified WAV contained 4.125 seconds
of audio, delivered in 3706 ms, with 17 input tokens and zero output tokens;
SHA256 b35eb4ecd78629579fcae23bcff254d52368be1f069903674808b87adff58aee.
The seller identity and unrelated research/GPU service configuration were retained.
Receipts and audio are retained as operator artifacts rather than committed binaries.

The offer subsequently changed to USD 6 per million input tokens (cached input
also 6), with zero output price. An explicit operator-funded key/model quota
policy now prevents the dedicated Kokoro seller key from consuming the owner
account starter quota; authentication, revocation, rate/concurrency limits and
actual usage counters remain active. This is an operator-funded route, not an
automatic exemption for unrelated keys, models or third-party compute.

Coordinator 0.2.122 is deployed from main
67a72c97d283ec0c388e4e564c586cd6a1b93504, immutable image
18db4ed982f9a0ad36ca2b12c2a76f2494face114f463063d81c03c6b40208df,
source ID c6f74871605a7324e56e56ed1aa731ec358a02bf855745f7aa2c5f943f3752da.
The overlay retained 328 unrelated JavaScript modules. Its exact compiled code
passed a real admitted speech request with zero account quota before promotion.

Paid gateway request job_56eb18fe03784ad18d5db91fb9c40c40 completed on the
physical MRPUCCHI replica: 14 input tokens, zero output tokens, 4.125 seconds of
verified audio. The account balance remained 24876 before and after the request.
Its gross voice charge was 84 micro-USDC. The shared buyer channel also included
458 micro-USDC of research, so the combined 542 micro-USDC settled as 521 to the
seller and 21 protocol fee. Base transaction
0x5cd390fa90006ceb557619591bfe265b3e2a7a8f4e29a3bf1260464b03647eaa
succeeded at block 52772381; its USDC Transfer logs were independently checked.
The commission belongs to the combined channel, not an isolated voice payout.

This was a controlled test between operator-owned buyer/seller accounts, not
external customer revenue. ANTS rewards for this route remain unverified and
must not be inferred from USDC settlement or self-test traffic.

### Kokoro voice controls: source and isolated physical pilot (2026-10-18)

English is the default; Spanish is explicit via language=es. The request accepts the five documented voices and speed 0.5 through 2. Contract, coordinator dispatch, request identity and response checks have focused automated coverage. An isolated MSI CPU pilot generated English default, English male, slow, fast and Spanish audio: the same 14-token English text produced 6.5 seconds at 0.8 and 4.45 seconds at 1.2. No public-path deployment or OmniRoute/AntSeed control verification is claimed by this entry. Existing Kokoro pricing remains zero.
## Experimental Kev decision graphs

Physical qualification and experimental serving rollout, 23 October 2026.
**A complete 256-token AntSeed streaming buyer request is verified at zero model
price.** The independently enrolled decision cell is online after repairing
executor availability, health compatibility and local HTTP deadline handling.
The requested `jev` alias identifies independent [Kev-4B](https://huggingface.co/jaredpalmer/kev-4b),
not TypeSafe Jev weights. It scores supplied choices and returns a choice, p(true)
(`noul`), or probability-weighted level (`score`); it generates no prose or output tokens.

### Pinned artifacts and preprocessing

The Apache-2.0 [Q8 graph](https://huggingface.co/mys/kev-4b-GGUF) revision is
`9e37a4eb7def2f73a1bd1301218b063a48ad12c9`, 4,498,493,152 bytes, SHA-256
`51c9353a5ff0b8e2f7cd7262359c0b26ea54b327214fe26a5da52b505b2978e8`.
It is a serialized ggmlc graph, not a llama.cpp file. The compiled artifact supports
2048 tokens and 16 options; this experimental serving contract admits **at most
256 input tokens, one question, batch 1 and one simultaneous whole-cell job**.
The embedded temperature is already baked into the head; applying another one is incorrect.

The community converter incorrectly labels this Qwen vocabulary as Gemma/Metaspace.
All 248,077 vocabulary IDs and 247,587 merges match the original Kev checkpoint
at `6cfce5c2fa4b4bd64026336ab649c5ca78857d52` exactly. Correct preprocessing uses
its NFC/Unicode Split/ByteLevel tokenizer, SHA-256
`06b9509352d2af50381ab2247e083b80d32d5c0aba91c272ca9ff729b6a0e523`,
and official tokenizers 0.22.2. Merely relabeling the approximate C++ tokenizer
as GPT-2 is insufficient: a hyphenated English fixture still tokenizes differently.
Actual input tokens are billed; padding to at least 64 positions is not billed.

### Physical execution and numerical checks

Each laptop holds only its required weights. The three stages cover blocks 0..7,
8..19 and 20..31 plus the decision head. Their shard SHA-256 values are respectively
`1ea5b923a3359eb3d6ecd683792b6723795c8d2fdf3d2a31d50219bf109dc325`,
`02df8d07f3d7c7e47829cbb55d73c4a18d39096a5ed030f97333be9c7a64a6a5`,
and `23fd6d438241135c4a23dab917dc81691d361ffca786aa84b7c1bc6dc23d6e35`.
Original source bytes reconstruct to the exact full-model hash. Live dependencies
crossing multiple stage boundaries are retained, rather than independently scoring
questions on separate computers.

With the correct original tokenizer, six complete decisions executed on three
distinct owned Windows laptops over NetBird Internet relay:

| Fixture | Actual tokens | Whole request |
| --- | ---: | ---: |
| Billing, English | 55 | 105.74 s |
| Billing, Spanish | 72 | 104.68 s |
| Explicit fact, English | 32 | 93.98 s |
| Explicit fact, Spanish | 37 | 88.28 s |
| Severity, English | 38 | 91.09 s |
| Severity, Spanish | 47 | 99.64 s |

These are six functional examples, not an accuracy benchmark or a latency SLA.
An unpartitioned run of the exact original Q8 artifact in an isolated, networkless
existing server container reproduced the English billing fixture's 16 logits
exactly: maximum difference zero. It selected billing with probability
0.9715933970626583. The reference had a different I/O/CPU budget, so its latency is
not comparable with the laptops.

The subsequent native sublease gateway also completed that fixture across all
three laptops in **90.63 s**, 55 actual input tokens, zero output tokens. Its
source identity is `a021aee22d58d74d3cc1bbfdfd21ec71e9ba1873a1e400c1a0313d8bad99d6b6`.
An activation receipt binds this route, exact source closure, tokenizer, physical
identities, input frame and full-model reference; its maximum logit difference is
zero. This is still private qualification, not account enrollment or public buyer proof.

### Resource and failure controls

The earlier mapped CPU executable SHA-256 was
`3b3c4e101b4aecc4dfa3e958e6c61522cb931f94fa6317359f438516f1a01b26`.
Each native child has a Windows Job limit of 2 GiB private commit, 20% CPU and a
1536 MiB working-set setting. Mapped weight pages and OS cache are not equivalent
to private commit; do not describe this as a hard total-machine 2 GiB RAM cap.
One measured 98-token run used roughly 120..145 MiB private process memory per
stage, with substantially larger mapped working sets. Its logits were bit-identical
to the unmapped route; wall time was 140.77 versus 149.19 s in that single comparison.

Local guards bind the existing native node and MachineGuid hash and honor pause,
drain, schedule, model allowlist, CPU/RAM limits and live memory headroom. Short
remote permits use monotonic elapsed time with the complete network round trip
subtracted, avoiding dependence on synchronized Windows clocks. Cancellation and
expired permits kill only the request's native child; failures are not reassigned
to a different physical stage. A missing-stage attempt failed and a new request
after recovery completed in 148.29 s on the older private transport. This does not
prove resumption of an interrupted request.

A later scheduler lifetime probe reproduced an orphan: after its controller
exited, the child remained alive despite its own nested Windows Job. That earlier
core is therefore not eligible for public serving. The corrected native core is
`6fbea65343c24216c5208230c8447187d1a7f25c6271efdda20ded5e19b0b429`.
It independently holds a handle to the actual actor and enforces a wall deadline,
even if Python crashes. No-model native probes passed on all three laptops:
parent death returned exit 125; a 1000 ms independent deadline returned 124 in
1.016..1.063 seconds; the old unguarded invocation was rejected. Old passing
graph results remain historical evidence, not evidence for this new lifetime guard.

The corrected core completed a new 55-token, three-laptop decision in 86.20 s,
again matching all 16 full-model reference logits exactly. Its runtime source
identity is `735596577208dcbc16e78e1a1fe17dd9e15f85519188f2b0efbfafa32bbf9220`.
Its subsequent 256-token boundary request passed on all three stages in 345.02 s
including HTTP overhead (344.996 s recorded inside the gateway), with zero output
tokens. These are single observed runs under the same resource caps, not a speed SLA.
The private broker now also clamps native deadlines to the fixed qualification
expiry, and its private listeners shut down at that expiry. No public admission
or AntSeed buyer delivery is implied by these qualification receipts.

No GPU inference is claimed. A Vulkan build enumerated adapters only. Existing
Kokoro/embedding reservations leave insufficient unreserved NVIDIA memory for
these current shard sizes; those services and reservations were not changed.
PC-DANI performed orchestration and artifact I/O only, never model inference.

### Legacy diagnostics and publication gates

Earlier six-fixture receipts used the incorrect community tokenizer. They remain
useful graph/transport diagnostics, not correct preprocessing evidence. In that
legacy comparison the raw-logit difference 0.01352954 failed an exploratory 0.001
gate; the failed receipt is retained. A same-host partition control was bitwise
identical, and the later original-tokenizer whole-model comparison above passed.
Do not silently overwrite failed comparisons or claim their exact cause is proven.

The latest preserved-production coordinator build and 125 focused tests pass
(one opt-in real Kokoro test skipped). The full production snapshot typecheck
reports the same 22 pre-existing errors as its unchanged baseline; it is not
reported as passing. The separate AntSeed provider SDK probe passed with zero
configured prices, one slot and a model-specific 555-second relay timeout. That
probe used synthetic responses, no wallet, real model or seller announcement.

The full-context API regression also exposed a coordinator admission error:
it estimated tokens from the serialized decision JSON and reserved text output,
rejecting a valid 256-token native request as if it were a generative prompt.
Decision admission now defers the exact input bound to the pinned native
tokenizer before physical dispatch; other model admission remains unchanged.
The retained failing protocol test and the passing stream/non-stream regressions
use the same synthetic 256-token fixture. They test API admission and accounting,
not an additional physical run or AntSeed delivery.

Private receipts live under `outputs/kev-distributed-20261021`; secrets, identities,
model weights and caches are excluded from source/public delivery. Remaining
publication gates already closed include source promotion through PRs #70–72
and account-confirmed independent cell admission. A real 55-token SDK call and
a real 55-token OmniRoute/AntSeed buyer call returned the correct decision;
the buyer call did not meet the free gate because its implicit provider selector
attributed another provider's pricing. An explicit
`X-Antseed-Provider: mycellios-decisions` schema-rejection probe subsequently
recorded `served_free=1`, but executed no model and is not buyer qualification.

The 22 October 256-token buyer attempt failed: OmniRoute retried after an executor
availability error, then a physical contributor's heartbeat expired. No complete
256-token buyer result was claimed for that attempt. The native process remained alive; memory and
owner preflight later passed on all three hosts. The HP's existing nonblocking
hardware sampler and other installed native overlays were preserved.
The first TLS-reuse candidate passed 79 model-free tests and the public structure,
architecture and typecheck gates. Its source-bound, 55-token physical canary
completed in 102.80 s with all 16 reference logits bit-identical. A 256-token
private attempt failed after 9.47 s on an unavailable remote permit. These are
private qualification observations, not successful free buyer delivery.

Bounded idle transport probes isolated multi-second responses and timeouts on
one contributor while local owner checks were fast. Changing only that host's
NetBird home relay improved its next 12 idle probes without restarting voice or
embedding engines. A subsequent full-context private attempt still cancelled
after 22.50 s with generic native exit 125; the relay improvement alone did not
close the model gate. The current candidate preserves a bounded owner-cancellation
reason so that a policy-watcher kill is distinguishable from another native
failure. That changed source was physically qualified before serving on 23 October.

A stale, zero-token API reservation for an already failed job was reconciled
with the normal failure-settlement method, without changing balances or limits.
The seller replacement also produced a recorded embedding connection-refused
request; this was not a zero-downtime rollout. A later interactive embedding
query returned a valid vector and `served_free=1`. These observations do not
establish global interactive latency or long-term stability.

The full-context streaming buyer gate is closed by the 23 October evidence below.
Larger contexts, GPU execution and general task quality require separate qualification.

On 23 October, two more zero-token embedding reservations survived coordinator
restart after their jobs had already failed. They were settled with the existing
failure-accounting method under transaction locks, preserving balances, counters,
limits and jobs. A subsequent provider receipt returned HTTP 200 and
`served_free=1`; the caller had already exhausted its deadline while waiting for
admission, so this is provider recovery only. Startup recovery now has a narrowly
scoped candidate that settles such terminal zero-token usage before admission;
its deployment and full caller recovery require separate verification.

### Verified free AntSeed streaming buyer, 23 October 2026

The repaired native source
`ed0c9874176ef1dacf18b17d773e8ac71b91306c9bffc97e89491397b253ba3f`
passed a fresh 256-token private physical run in **329.27 s**, with all 16 logits
bit-identical to the prior whole-model-qualified reference. Its three distinct
physical contributors execute layers 0..7, 8..19 and 20..31/head over pinned TLS
through the Internet VPN route. PC-DANI executes no model inference.

A subsequent real buyer request through the AntSeed gateway, seller and
authenticated Mycellios API completed in **378.03 s** (**376.51 s native wall
time**). The successful final SSE decision and usage arrived with `[DONE]`;
the coordinator recorded completion and the gateway recorded HTTP 200,
**256 input tokens, zero output tokens and `served_free=1`**. The complete
envelope matches the pinned fixture, and all 16 native logits match the qualified
reference. Public, sanitized evidence is in
[`jev-public-buyer-evidence.json`](../tests/fixtures/jev-public-buyer-evidence.json).
This buyer used the existing gateway credential and explicit provider selector,
without OmniRoute's retry engine or automatic model retries.

The preceding non-streaming full-context attempt timed out at AntSeed's 300-second
initial-response deadline and cancelled the job. Long decisions therefore use the
existing SSE admission/heartbeat route; HTTP 200 or an early event alone is not
success. The bounded local HTTP adapter retains the nine-minute absolute native
lease, cancellation, no redirects and response-byte limits. Shared buyer/provider
timeouts, owner/resource limits and concurrency were not increased.

The native artifact is source-bound to commit `1f30878ccc1477488b4e167ceff3ca3ccba84d2b`;
the active worker adapter component is `e028e093b55eb2039614cc5a5016c9a53d4aea0e`
(artifact SHA-256 `5f23a2b5696873556a1da277e98ba2694bfa88d16138f7bbc0716ee3301877cb`).
Only the decision adapter and its map changed in the existing worker package;
the independent cell identity, permanent credentials, embedding repair and all
other worker modules were preserved. The coordinator's existing PostgreSQL,
capacity and heartbeat overlays and the seller's other providers/prices were
preserved. Kokoro and the GPU embedding engine were not restarted for this rollout.

These are individual experimental CPU observations, not a latency SLA, a measured
speedup, GPU qualification or a general decision-quality benchmark. Non-streaming
delivery at the 256-token boundary is not qualified. The pilot remains one
question, 256 input tokens, batch/concurrency one, and produces decisions rather
than generated prose.


### Windows Desktop caption publication (2026-10-31)

Preview 0.3.9 has a distinct `windows-x64-caption-fix.exe` installer in the
public Desktop catalog. SHA-256: `b138908982d036a9cf5cb566805304f257e6ce2a20cca82889988ffedc8ed02e`.
The extracted archive equals the visually qualified native package. Twenty-one
affected tests and scoped incremental types passed; a same-profile reinstall
retained three profile files and the bundled runtime, reopening the saved account
in one window without another login. Full public download and HTTP range 206
passed. This is not clean-OS or new inference evidence.

The immutable downloads artifact is `9e5e54a6c316200b476e6227abc835dc6b7c1c316032cc041f45a906f62ebee6`;
canonical main reviewed immediately before publication was
`2e7e9205438ccf53e4bcc990afc7ae920b587c73`. The runtime/API/worker were not
redeployed. The current download page, Linux/Fedora packages, headless catalog
and prior release URLs were preserved. Corresponding source includes the editable
Desktop sources and exact scoped compiled backport. Updates remain manual while
unsigned. Source changes remain uncommitted; this is an artifact backport, not a
merge of the integration checkout into main.

### Managed Desktop development copy (2026-11-01)

Development now prepares a private source copy and isolated npm tooling in the
device's local application data, preserving edits across reopening and stable
upgrades. The native bridge mounts that copy for individual development-chat
file tools and command working directories; model instructions do not choose its
root. The development window retains the owning stable account and Space while
Vite assets stay credential-free. There is no manual folder linking or database
project registration. Another PC starts its own copy.

Focused component and relay tests, incremental types, native/web builds and
Windows/Linux resource configuration passed locally. A real cold preparation
and CSS HMR check passed against the independent copy and dependencies; the
temporary edit was reverted. The final native bundle also passes node --check,
which now runs during build after an installed launch exposed a declaration
collision not detected by component tests.

The native candidate was installed locally with the original stable frontend
preserved, and the existing real-account chat reopened. Opening development
reaches the native computer-consent dialog; two-window acceptance of this
managed-copy revision remains pending the user's response. No agent work was
submitted for verification. This is not physical second-PC or clean-OS evidence.
Individual development chats are covered; group/scheduled execution and native
or backend hot reload are not qualified. No public installer, repository remote,
API/worker service or database was changed by this local activation.

After the user confirmed consent, a later launch used a connected web UI without
the settings launch button. A native File / Open development command and
Ctrl+Shift+D now provide entry independently of web release, through the same
permission/admission handlers. Eight affected tests, incremental types and the
final native bundle build/syntax check passed. This revision was installed and
the app reopened; Windows automation failed while selecting the new window, so
installed two-window acceptance still requires manual observation of the shortcut.

The missing settings button was subsequently traced to Windows package filesystem
virtualization: an ordinary same-user process saw no local renderer preference,
while the packaged tooling saw its virtualized copy. The native archive was
identical in both contexts. The previously qualified web artifact was installed
and activated in the ordinary Desktop profile, with no account/session files
copied. A separate ordinary process confirmed the preference and bundled source/npm
resources. The running window must restart to load it; visual installed acceptance
remains pending that restart. This replaces the remote stable frontend locally;
the earlier byte-preservation result applies to the native-only installation step.

### General project browser beside chat (2026-11-01)

The new local candidate supersedes the managed development launcher above. The
existing review panel opens HTTP(S) project URLs beside any chat, with tabs,
navigation and element selection. A comment, selector and cropped capture enter
the editable composer; the user still sends the message. Attachment refusal keeps
the selection and comment available for retry. The development settings action,
File menu launcher and Ctrl+Shift+D are removed from the active native/UI flow;
ordinary project selection and existing development copies are preserved.

Desktop pages run in sandboxed native views with separate ephemeral sessions,
without the application bridge or account cookies. Admission and capture are
bound to the owning account/chat/Space and navigation generation. Native pages
hide below application dialogs. Selection consumes its click; cross-origin frames
are selected as containers. The browser does not start project servers or grant
file access. Existing project servers retain their own hot reload. The web-only
iframe fallback still requires frameable, cooperating pages.

Eighty-three focused browser, inspector, session, preload, panel, attachment,
composer and concurrent language-entry tests passed locally, alongside scoped
incremental types, scoped Biome checks,
native build/syntax verification and a production web build. A real Electron
fixture verified isolated navigation, trusted selection and capture, no iframe
click-through, cookie-refresh continuity, stale-capture rejection, chat isolation
and Vite CSS hot reload without replacing the document. A separate fixture using
the actual React components verified selection into an editable unsent draft and
layouts at 1440 and 390 pixels. These fixtures use no real account or model calls.
The finish review's four behavioral findings were corrected and requalified.

The native candidate preserves the separately installed relay-recovery repair:
its source hash matches the repair's qualification, and the compiled relay class
differs only by audited bundler identifier renaming. Eighteen relay/host tests in
four suites passed again. The structure gate passes; the broad architecture gate
still reports pre-existing Agent integration dependency cycles and oversized
modules. No public release or backend/worker deployment was performed. The browser
candidate was subsequently installed locally; the saved real-account chat reopened
and the Browser panel was opened beside it, with its close control below Windows
caption controls. No agent message or real-account annotation was submitted.
Selection/capture/HMR evidence remains the anonymous fixture evidence above.

A concurrent setup-recovery repair then composed only dist/setup.css, setup.html
and setup.js over the installed browser artifact. Independent comparison confirms
the browser main/preload/inspector are preserved byte for byte and the legacy
development shortcut remains absent. The resulting native archive digest is
`20f02718df5d1f0aa420a85e6777b0392e027f8a94eb9140608c1f9c480df8b0`.
That task's later restart initially returned to connection recovery; a subsequent
ordinary launch recovered the real-account chat again with Open browser present.
This local observation does not establish long-term connection reliability.

### Native project entry visibility (2026-11-01)

A local follow-up found a running native executor but no consent in the ordinary
Desktop profile; the packaged tools' virtualized profile is separate evidence.
The project availability probe also hid its entry after any remote identity
failure. Availability now advertises the configured main frame and initialized
native host, while access/connect keep their original identity and consent checks.
The real Mycellios profile now shows Use this computer and Project and preview.
The Mycellios agent was subsequently connected through the native access flow,
with matching consent, and its native folder picker assigned the canonical
mycellios-agent-canonical-20261029 checkout. On 2 November, the running native host
confirmed that exact project environment and read project/package.json for this
agent. The recorded check made no project-file modification or model request.

The frontend preview at http://localhost:5191/app is running and open beside that
chat. Anonymous browser verification rendered the page without JavaScript errors
and received Vite's HMR connected frame. It forwards API requests to the existing
https://www.mycellios.com/agent service; no local workers or database connection
were started. Its isolated browser session shows language setup. Preview account
authentication and a model-generated edit remain unverified; no concrete frontend
change was supplied by the user yet.

Nineteen affected tests, scoped incremental types, native build and syntax check
passed locally. Only the availability handler in installed dist/main.js changed;
browser, caption, recovery and relay repairs were preserved. Native digest:
`73e26f2e78a8a5dcf59212e366f8b24396494771e6caa8b9d0dd53ac3fc64cba`.
No production service, public package or agent message was changed or submitted.

### Automatic native workspace acceptance (2026-11-02)

After a subsequent Desktop restart and renewed user consent, the optional folder
picker was cancelled. The connected Mycellios agent's native environment had no
selected project. The existing native transport provisioned its persistent
per-agent directory, executed a command there, then executed a read-only package
check in the explicitly requested canonical checkout via cwd. Both commands
returned exit code zero and the project package name was mycellios. This proves
that manual folder selection is unnecessary for native command work. The check
made no model request and changed no project file; it does not establish a
model-generated edit. The local browser preview was reopened beside the chat.
The final scheduled automatic-workspace and anonymous frontend/HMR checks both
passed after the restart. Browser account authentication remains unverified.

### Project service Play/Stop (2026-11-02)

The local candidate adds Run/Stop, named service profiles and folded logs to the
existing Browser panel. First Play submits an idempotent preparation request to
the current owned agent after native consent/connection; subsequent Play reuses
portable .mycellios/run.json. The absolute binding stays in native machine-local
storage. The native manager owns foreground process trees, validates dependency
order and loopback readiness, cancels pending auto-start and opens ready URLs in
the adjacent browser. It does not own daemon/container/system-service lifecycles.

Twenty-two focused tests, scoped incremental types, scoped lint, web/native build
checks and the root structure/UI-kit gates passed locally. Real Windows processes
verified three-service ordering, partial failure, cancellation and preservation
of an unrelated listener. Anonymous real Electron acceptance verified scoped IPC,
an isolated embedded page with no app bridge and revocation cleanup. Actual React
controls passed desktop/390px checks with one fixture preparation reused across
profiles. These are fixture results, not a real model-generated configuration.
The broad architecture gate retains existing integration cycles and oversized
modules; it was not waived. Local installation is recorded separately; no public
release, API/worker deployment, commit or push was performed.

The qualified candidate was subsequently installed locally, preserving every
other native archive member and the previous recovery/browser/caption repairs.
The app reopened with its authenticated session, and Run/Stop/log controls were
visibly confirmed in the Mycellios chat's Browser panel. Installed native digest:
`a860eb354a86617d7b0190630c953348abcda29e9daeb8e1fa5f7d82f802d15d`.
The real-account Play action and model-generated preparation remain unexercised.


### Quiet Browser preparation candidate (2026-11-02)

The user's real Play screenshot exposed the legacy synthetic setup prompt in the
main conversation. The new local candidate creates an idempotent auxiliary
`project_prepare` task on the same agent/computer/thread without a user message or
chat steering. Existing background classification suppresses narration, progress,
normal transcript/history text and sidebar activity. The Browser keeps compact
preparation state and folded bounded final details. Necessary user-input cards
retain their existing explicit approval flow.

The API resolves ownership before creation/status/cancel. Stop cancels the exact
owned preparation and its fenced computer work, preserving unrelated runs and
steering. Native service lifecycle and internal preview navigation are preserved.
A failed cancellation remains retryable. The worker retains setup results for
Browser details without giving ticket-board instructions. No new Mico, provider,
folder picker, synthetic chat message or database migration is introduced.

Local evidence under src/agent/outputs/project-preparation-quiet-20261102 includes
146 distinct passing tests across focused reports, incremental API/executor/web
types, scoped lint, canonical API/worker bundle syntax checks, a production web
build with unchanged source manifest and actual React/Chromium desktop/390px
screenshots. The main-chat DOM stays unchanged during success, failure and Stop;
details stay folded, the preview stays embedded and no external popup opens.
The model response and native bridge are fixtures, not real-account execution.
Root structure/UI-kit gates pass; prior broad architecture failures are not waived.
One invalid CP1252 dash in another local change's main.tsx comment was converted
to UTF-8 without changing any other byte; the original and hashes are preserved.

Activation remains pending under the user's local-only/no-deploy instruction.
Worker trigger support must precede the API procedures and client update. No
production service, installed app, historical message, Git commit, push or merge
was changed by this candidate. The earlier installed Play/Stop build is unchanged.


### Native agent project workflow (2026-11-02)

- Qualified on the installed Windows Desktop with the installed agent: local
  discovery, existing SSH configuration, service/mount identification of a live
  checkout, exclusive temporary-file creation/read/modification/removal observed
  from host and serving container. Final command/SSH exits were 0. HEAD, Git status
  and staged/unstaged diff hashes were unchanged; no functional code or services
  were modified. The evidence covers the project workflow.
- After Desktop relaunch, a second actual agent execution read private PROJECT.md
  and reused its verified destination without repeating discovery; HEAD and marker
  absence checks passed in host/container with exit 0. Project notes contain no
  credentials. Native admission adds the standing workflow through conflict-checked
  bot instruction updates, preserving existing owner instructions.
- Local checks: 31 affected web tests (native-computer-execution,
  native-computer-workspace, rpc); focused incremental typecheck against the current
  local contracts. The installed frontend preserves the preceding renderer assets
  and native package. Hosted web/backend promotion is separate from this PC update.


### Compact native activity and initial project admission (2026-11-02)

- Installed Windows status keeps health and elapsed time visible, with technical
  activity inside a closed disclosure. Qualified at narrow/wide widths in both
  themes with the actual installed component and explicit synthetic state.
- Initial assignment preserves an automatic introduction awaiting its first answer
  on an unused placeholder. User work, active introductions, provisioned computers
  and control/execution leases retain the existing blocking rules. The real local
  API fixture covers both admission and protected cases in the current Linux image.
- 29 affected tests and focused incremental typing passed locally. The actual
  previously blocked new agent received its dedicated workspace and completed the
  user's pending message without cancelling its introduction or losing the draft.
- API promotion preserved the current concurrent runtime modules, image, credentials
  and mounts, retaining the prior container for rollback. No schema migration or
  worker replacement. Hosted web frontend promotion is separate from the installed
  Desktop renderer update.


### Remembered native account permission (2026-11-02)

- Installed Windows Desktop persists account/server consent independently of
  sessions, Spaces and transport tokens. Restoration revalidates identity;
  revocation clears local and account grants and blocks stale permission records.
- Physical restart qualification called the real native computer.requestAccess
  bridge: allowed=true without a dialog. No conversation or command was replayed.
- 16 local tests and five installed-handler scenarios passed, with focused
  incremental typing. Three unrelated opt-in checks remained skipped. The native
  archive preserves 5627 other file contents and unpack flags, with a rollback
  archive retained. No hosted server or public installer was changed.

### Quiet Browser preparation activated and checked (2026-11-02)

- Following explicit authorization, deployed worker support before API creation,
  then installed the Desktop renderer. Synced origin/main was
  `2e7e9205438ccf53e4bcc990afc7ae920b587c73`; immutable server release
  `177faff1a17839f81d788fe1393043874bda704be16fd21dcf2e17485e7cf33a`
  preserves the verified live engine/task/skill changes. No schema migration,
  push, merge or public installer release. Hosted frontend assets are unchanged.
- Exact release passed 134 focused backend tests plus one selected actual
  executor fixture, incremental typing and local Linux smoke with the production
  images. Client qualification includes actual Chromium desktop/390px controls,
  a guarded production build and the initial native-connect polling regression.
- Installed acceptance exposed a concurrent native repair that removed the host
  wrapper workspace accessor. Repaired only that forwarding entry over the exact
  current archive; all other files and the active renderer were preserved.
  Ten real host tests and the exact packaged wrapper reproduction/repair passed.
  Current native digest is
  `501d8396b9e6fda02d12e074608282a88e7508315cef701b75ac55effd7a4858`;
  renderer build `20261102083521` retains concurrent activity/timer improvements.
- Actual Play created and completed `cmvz0o3e9000f01pihs3ujord` as
  `project_prepare`, with no source message. User messages remained 10. Its
  retained result is visible only in Browser details; the main chat received no
  new technical prompt, narration or final response. The prior historical prompt
  remains. Sidebar preview text stayed conversational; its timestamp advanced.
- This checkout still cannot start: incompatible linked dependencies fail Vite's
  `@mycellios/core/screen-reconnect` resolution. The agent correctly left configuration
  unprepared and reported the reason in folded Browser logs. This is a verified
  quiet preparation flow, not a claim of service readiness. Stable app remains
  open; no unrelated listeners were stopped and no external browser was opened.
- Evidence: `src/agent/outputs/project-preparation-quiet-20261102/QUALIFICATION.md`,
  `deployment.json`, `native-workspace-proof.json`, `native-workspace-installed.json`,
  `play-after-native-fix.json` and `play-completed-quiet.json`.

### Local Browser service startup and stop qualified (2026-11-02)

- Replaced this Agent checkout's dependency junctions to a sibling with its own
  npm installation and the verified package lock, preserving the former links
  for recovery. Vite resolves first-party sources in this canonical checkout.
- Real acceptance exposed lost Play intent on transient status timeouts and a
  process-global Koffi type collision across native bundles. Pending intent now
  survives transient observation failures; Stop/revocation still cancel it.
  Anonymous Job structures preserve independent Windows process ownership.
  Startup cleanup now preserves the original refusal before killing children.
  Identity reads retry one timeout only; commands and access refusals never retry.
- Twelve affected React tests, nine actual desktop-relay tests, the startup
  error regression and the independent Windows process-tree regression pass
  locally. Incremental typing and the guarded client production build pass.
  Exact packaged class/Job checks and archive file comparisons qualify the
  installed repair. This does not claim the broad integration suites passed.
- Final local native archive SHA256 is
  `588ab77101b576f1797e7bc7d4653c663383edd998afed31b053e9206d49a772`;
  renderer build `20261102093850`. Normal app restart activated both. In that
  exact installed app, actual Play -> Stop -> Play opened
  `http://127.0.0.1:5192/app` in the native lateral Browser. App and HMR client
  returned HTTP 200; Stop closed their port and preserved a separate existing
  preview. Main-chat user count stayed 10 and raw sequence stayed 33, with no
  new preparation run when reusing configuration. Old chat history was retained.
- Automatic preparation produced a frontend-only profile; local API :3100 is
  still absent. The language screen renders, while data/auth/bootstrap requests
  cannot complete. This verifies the service controls and frontend preview,
  not a complete local backend. Stable app and preview remain open. No public
  deployment, push, merge or installer publication in this follow-up.
- Evidence: `src/agent/outputs/project-dependencies-play-20261102/QUALIFICATION.md`
  and `installed-acceptance.json`, with the recorded native hashes and real
  start/stop HTTP observations.

### Local API, accounts and persistent data in Browser preview (2026-11-02)

- The canonical source now exposes `npm run dev:local:backend` and
  `npm run dev:local:web`. The Browser profile starts the existing embedded
  PostgreSQL/API plus a local Graphile worker, waits for database-backed API
  readiness and a fresh worker heartbeat, then starts Vite. No Docker service
  or detached process is required. Two owned service trees contain all four
  components; source backend changes reload with Stop/Play and frontend changes
  retain Vite hot reload.
- State, random keys and accounts persist in ignored `data/project-preview`.
  Minimal environment construction and explicit dotenv isolation prevent
  inherited production database, SSO, telemetry and model credentials. Auth uses
  the normal local password endpoints, runtime database roles, row security,
  encryption and PostgreSQL realtime. No login bypass or stable-session copy.
- Nine affected local tests, Prisma generation and scoped incremental typing
  passed through the shared scheduler. Real HTTP testing through Vite verified
  local registration/login, authenticated bootstrap, Space creation/rename/read,
  sign-out and anonymous 401. The first request sequence timed out under PC load
  after creating its account/data; subsequent before/after-restart sequences
  passed. No broad integration-suite or live-model qualification is claimed.
- Actual installed Stop closed API/readiness/Vite/PostgreSQL ports and terminated
  all 22 recorded owned PostgreSQL process IDs, preserving the separate prior
  preview and saved state. Play restarted the final heartbeat-based source
  backend; the same account logged in and read the same saved Space afterward.
  Native Browser showed 2/2 services and the normal local sign-in/registration
  screen at `http://127.0.0.1:5192/sign-in`. Passwords were not entered through
  Computer Use. The user can register their own local account there.
- Stable main-chat count stayed 10 user messages and sequence stayed 33, with
  no new preparation or chat message. Stable app and local preview remain open.
  Installed native archive remains
  `588ab77101b576f1797e7bc7d4653c663383edd998afed31b053e9206d49a772`.
  No push, merge, hosted deployment or installer update in this follow-up.
- Evidence: `src/agent/outputs/project-fullstack-20261102/QUALIFICATION.md`,
  `acceptance.json`, `actual-stop.json`, `auth-data-after-restart.json`,
  `unit-tests.json` and `source-hashes.json`.

### Desktop update continuity prepared (2026-11-02)

- Canonical local Desktop source is prepared as 0.3.10, including remembered account/server permission, generic PC/project admission, compact activity and the earlier native-engine/task/skill capabilities. Existing retry, model/contribution behavior and the newer Browser/runner are retained.
- Packaged official /agent UI is selected after an older profile override expires, with root assets kept separately for managed local mode. Authentication/API traffic retains its existing origin/session. Ordinary and unified packaging reject missing or stale native/web/local-backend receipts.
- 328 focused cases and 5 packaging cases pass, with scoped incremental typing and native/backend/both web builds. The actual compiled backend boots against temporary PostgreSQL, returns health/session HTTP 200 and shuts down cleanly. Upgrade fixtures retain permission and private project notes.
- Structure verification passes. The general imported-Agent architecture gate remains failing (10 cycle groups, 25 module-size findings); no public installer, main integration, commit or deployment is claimed. Physical OS upgrade and authenticated native-provider inference are not covered by this task's fixtures.
- Evidence: src/agent/outputs/update-continuity-20261102/QUALIFICATION.md and verification.json. Qualified source digest: 64f9111bb8a537e0bdecc744b1a83f43e47532f7f3708c027e55bbfc3e9f7688.

### Native replica availability and evidence (2026-10-26)

The deployed coordinator preserves its existing PostgreSQL, authentication and
credit-wallet overlays. Bounded worker observations prevent stalled health or
hardware probes from blocking heartbeats; missing readiness stops new admission.
An operator-only native qualification uses three normal leased executions and
binds their signed receipts to the current authenticated session, source build,
model digest, activation and physical GPU node. It preserves zero generated text
tokens for embeddings and speech. A pinned backend watcher refreshes only the two
approved replicas, with a persistent three-attempt daily limit per worker.

The RTX 2060 completed both three-request qualifications, a direct HTTP vector
request with 2,560 normalized dimensions and a Spanish WAV request. Reconnecting
the embedding worker invalidated its previous session proof; the watcher produced
a new proof for the replacement session. Its managed Windows bootstrap also
passed a real cold start with normal priority inside the unchanged 4 GiB / 90%
Windows Job, preserving the pre-import barrier and kill-on-close protection.

The actual economic evidence authority accepted both direct API receipts in a
read-only preview. No customer debit, contributor credit or settlement was
performed by that preview. The public AntSeed request returned 502 and the seller
reported advertising paused below its gas floor; this rollout did not fund its
wallet or qualify that external route. These are two replicas on one physical GPU,
not evidence of inference distributed across two physical computers. Sanitized
identities, receipts and observations are recorded in
[`native-replica-production-evidence.json`](../tests/fixtures/native-replica-production-evidence.json).

### AntSeed production follow-up (2026-10-26)

This follow-up supersedes the preceding preview-only and failed public-route
observations. Actual customer requests for Spanish speech and GPU embeddings
completed, each with a persisted execution receipt and balanced internal-credit
settlement. Both execution and economic signatures were verified, and the
customer could retrieve both settlement receipts. These are non-monetary
Mycellios credits, not AntSeed revenue or on-chain settlement.

After deployment and credential rotation, fresh requests through OmniRoute,
AntSeed gateway, seller and Mycellios completed with HTTP 200 and
`served_free=1`. Speech used the RTX 2060 replica; embeddings used the native CPU
pipeline selected by the scheduler, returning 2,560 normalized dimensions.
Both recorded zero generated-text tokens and persisted execution receipts.
The public speech job has an internal settlement; the public CPU embedding job
has none. This does not qualify CPU financial contribution or establish inference
across two physical computers. Sanitized observations are in
[`antseed-native-e2e-production-evidence.json`](../tests/fixtures/antseed-native-e2e-production-evidence.json).

The seller explicitly selects its existing speech, research and decisions
providers. The stale text provider returned 503 and is excluded from selection;
its original configuration remains recoverable. Identity, remaining prices,
images and resource limits were preserved, and plugin versions are pinned.
Research and decisions were preserved, not newly qualified by these probes.
Three credentials exposed during diagnosis were rotated in the canonical vault
and consumers; all replacement credentials returned 200 and all revoked values
returned 401. Account identity, quotas and permissions were preserved.

Production health returned 200, PostgreSQL was connected without an error, and
the qualification watcher was active. The deployed coordinator source identity
is `sha256:bb4c6d7950156bd8e69eda1f3f33e2e3e446ae91d15dc933a23e53808217a2b9`,
based on fetched main `4f4d8e8745348b199da4e1e0dbd6a0fa09ab95d1` plus
the recorded local reliability patches. This does not imply those patches were
committed, pushed or merged.

An earlier SDK observation paused advertising with a Base mainnet balance of
0.000038496637378844 ETH, below its 0.00005 ETH floor. The operator subsequently funded
the wallet. The operator's recovery evidence at 18:43 UTC records the SDK reporting
0.002168874558129165 ETH and advertising resumed. The previous funding request
is obsolete; no additional transfer is requested. This intervention performed
no transfer or gas-guard bypass. Successful requests and announcement recovery
are bounded observations, not a continuous-availability guarantee.

### Public embedding admission ingress (2026-10-26, 21:07:39 UTC)

A separate ingress validator now rejects invalid embedding envelopes before
upstream job creation or usage reservation. It reuses the exact deployed embedding
contract and delegates authentication to the coordinator's protected, read-only
execution-receipt-key endpoint. Valid requests retain their original body bytes,
authentication and idempotency headers; other models keep their existing route.
The HTTP handler's cancellation path was exercised with a fixture executor, not
physical inference. The native coordinator process itself was not replaced.

Nine local transport tests passed. The unmodified production coordinator image
with isolated PostgreSQL passed 23 HTTP cases covering validation, real API and
operator authentication, and native handler cancellation on deadline/disconnect.
The exact Nginx image preserved an active SSE call through both promotion and
rollback. TypeScript, architecture and structure checks passed before activation.
The isolated builder reproduces identical executable/configuration bytes using
its explicitly pinned TypeScript 6.0.3 compiler API; TypeScript 7 remains the
project's normal typechecker. The extra ingress source identity is
`sha256:da905e65d83e9c7bd66854df833bd13d479d47e7916643a15383ada9832e9fb6`.
It is a pinned addition to the existing runtime image, not code contained by
base source commit `c7b4479` or a replacement for its coordinator build identity.

Activation used Nginx reload only. A non-generative CORS preflight verified the
live route marker before one negative HTTP control returned 400 at the validator.
The protected container IDs, images, start times and host PIDs remained unchanged,
and public health returned 200. The validator publishes no host port, holds no
stored API key or database credentials, and runs with a read-only filesystem.
Its JSON bound is 2 MiB; non-JSON parser exceptions and other endpoints remain
upstream. Existing ingress buffering, limits and logging were preserved.
Explicit request deadlines also bound the proxy transport without rewriting the
body or retrying execution. Existing seller channels and engines were preserved.

This covers the public chat-completions ingress used by the selected speech and
embedding provider. Direct/internal port 4174 callers remain outside this filter;
there is no claim of global coordinator admission closure. A subsequent client
readback reported three new vectors after its post-activation baseline, all three
valid, and eight successful free gateway responses with one concurrency rejection
in a short window. Further validator rejections occurred after the single control
request. These observations show continued operation and pre-execution rejection,
not a measured migration speedup or reduction of on-chain channel-open fees.
The channel opens before its request payload is validated. Buyer addresses in
metering do not establish the operator or originating process. No buyer was
blocked and price, account limits, daily cap and channel TTL were not changed.

Sanitized evidence: [native HTTP cases](../tests/fixtures/embedding-ingress-native-http-evidence.json),
[active-stream reload](../tests/fixtures/embedding-ingress-reload-evidence.json) and
[activation receipt](../tests/fixtures/embedding-ingress-deployment-evidence.json).

## Agent integration authentication candidate (2026-11-04)

The local candidate resolves each toolkit's enabled custom auth configuration on
an explicit connect attempt and pins it to the owned authorization session.
Managed defaults and genuine no-auth toolkits retain their existing route.
Disabled-only and ambiguous custom configs fail closed. Missing operator setup
uses translated copy; raw provider JSON and request IDs are not user-facing.

The operator CLI can prepare a credential-free template plan and apply that exact
reviewed file by SHA256. It retains existing/disabled configs, rechecks concurrent
creation, supplies no shared credentials and never retries an uncertain POST.
An authorized provider-project application was read back successfully. This is
template-state evidence, not authenticated provider or tool-execution acceptance.
Services requiring their own developer app, including X, remain dependent on
operator-provided OAuth configuration. Private project reports are not committed.

Local verification passed 92 focused Agent and catalog/release-note tests,
six operator CLI tests, root structure/architecture/type checks, the shared UI-kit
gate, API/worker/web types and builds, and credential-free compiled server startup.
The real integration dialog was reviewed at desktop, tablet and phone widths with
an isolated fixture. The dedicated CI browser proof exercises those widths,
legacy error hiding and an independent successful connection without real accounts.
Check its screenshots and the complete release checks on the exact candidate SHA.
The standalone adapters package typecheck still reports existing errors in
unchanged runtime/test files; the deployed API and worker typecheck commands pass.

A separate local Fedora caption backport keeps the native overlay transparent and
restricts theme messages to symbol colors. Its ten focused tests pass; installed
Electron visual acceptance and a replacement installer remain unqualified.
Neither these source changes nor a new native package have been published.

The combined release candidate also retains the serving backend's independent
Mico task conversations, owned local task/worktree admission and bounded command
observations. Its previously applied migration is recovered byte-for-byte; no
new migration execution is implied. The runtime sources were reconciled against
their recorded main base while preserving newer continuation/retry fixes.
134 focused preservation/integration tests pass, together with API/worker/web/
Desktop types, server builds and credential-free compiled startup. Private source
receipts retain the comparison; production promotion is still pending.

## External browser integration authorization candidate (2026-11-04)

Managed integration connections from the catalog and chat cards now request an
ordinary external browser target. The original client still confirms the owned
connection through the server, including when Desktop returns no popup handle.
Existing cancellation, revocation and account ownership checks remain in place.
Generic SSO, model and MCP authorization retain their existing popup behavior.

The existing update announcement describes the change in all 13 web locales; its
guarded refresh action remains unchanged. Focused qualification passed 36 tests
across Desktop routing, chat connection cards, server completion polling and
release notes, together with web/Desktop typechecks and the web production build.
Root structure, documentation, text format, UI-kit, component-boundary, architecture
and typecheck gates also passed.
A read-only routing check against the installed Fedora host confirms that an
external target bypasses its named integration popup policy; no installed files
were modified and no browser or real account authorization was exercised.

An isolated browser regression now covers the catalog connection with an external
target and a null popup handle. That new browser case has not yet run in CI.
Publication and deployment require the exact merged-main release checks and a
separate promotion receipt. These local checks do not establish successful X
sign-in or provider tool execution.

### Unified settings publication — 2026-11-05

Published the searchable account/Space settings shell as a web-only release.
Compiled revision `a2c59c3455ca4804e3d12210fcbeb41196192f79` includes synchronized
main `ec93ee68e9e3d67e50b2683791dc605de7ff6e84`; it retains current task/routine
isolation, failed-helper notifications and the canonical production skill editor.
Marketplace and continuous-voice entry remain separate capability-gated work.
The original development checkout and its unrelated changes were preserved.

Incremental web typing and 249 focused tests passed on the integrated source on
the maintainer's PC. The constrained compiler also passed those checks and built web
`20261105033045`. Its sealed artifact SHA256 is
`db33e917ff2f60807a09c0b7840e58cb0871a124f8ead3cdbc88118fd1a1ab7b`.
The previous canonical settings browser scenario passed, but the integrated
scenario stopped at production's retained language-choice screen. Its setup was
aligned with that screen and the account menu; no passing rerun is claimed.
Further browser/CI repetition was omitted under the owner's proportional fast
delivery instructions. The design capture uses synthetic local data.

Private loopback and public HTTPS qualification passed for readiness, the new
entry and Settings chunk, 15 initial assets, anonymous session handling and
`/agent/` PWA scope. Read-only inspection in the signed-in production browser
confirmed the new menu and served build. No account preferences were changed.
An initial Python HTTP probe received 403 and triggered automatic rollback;
qualification with the existing curl transport succeeded on the second promotion.
Previous configuration and immutable assets remain available for reversal.
API, worker, database, coordinator and other protected container identities/start
times were unchanged; no migration, financial action or native installer update
was performed. Full CI was not run. Detailed receipts and logs are retained in
`outputs/settings-prod-20261105/` and the owned server release directory.

## Apps authoring standard — local foundation (2026-11-05)

Apps v1 has a strict manifest/action contract, semantic graph/type/permission
validation, a bounded read-only bundle CLI, a complete video-studio definition,
creator skill and authoring guide. The [standard](../specs/apps-standard/spec.md)
separates definition admission from actual runtime qualification and publication.
Versions are immutable, project versions remain pinned, actions are declared
contracts and both execution targets require independent future qualification.

The 51 affected tests, three scoped authoring checks and an incremental typecheck of the Apps contracts, public
exports, CLI and tests passed on the maintainer's PC in an isolated checkout. Tests cover
unsafe definitions, cycles, typed references, altered assets, path traversal,
symlink escape, bounded reads and immutable-version CLI behavior. The broader
contracts check encountered its existing credit-units.test.ts extension error;
it is not reported as a passing package-wide check.

No Apps catalog/sidebar, renderer, project-store migration, executable action
adapter, billing or publisher was enabled. No global skill/profile installation,
paid call, render or production deployment was performed. Full CI and physical
local/Cloud execution qualification were NOT RUN under fast-delivery mode.
## Mico work controls, concurrent tasks and workflows (local source, 2026-11-05)

The Mico task bar now exposes revisioned delegated-work controls and an owned
recent-work overview. Pi Micos admit 1–4 simultaneous turns atomically across
workers, with one live turn per thread. Private Pi tasks reserve the existing
exclusive computer lease before computer operations; native provider sessions
remain single-turn. Existing resource reservations, permissions and models remain
in use. The visual workflow editor supports manual/cron triggers, instructions,
Micos, text conditions and outputs. Executions freeze a graph version, persist
private step Runs and resume via the existing reconciler. Workflow Stop atomically
cancels its Runs and records the existing durable process teardown outbox.

Local qualification passed 285 directly affected tests, incremental web/API typing,
and the isolated PostgreSQL acceptance script (16 recorded checks, including the
actual additive migrations, concurrent admission, stale controls, owner/Space RLS,
step recovery and durable Stop). Adapter typing also passed in the isolated remote
compiler. Earlier local checks hit memory limits; those attempts were not passes.
The final browser fixture passed on the PC: task controls, concurrency selection,
workflow save/run/stop, desktop/mobile layout and light/dark task navigation.
The desktop-width assertion caught and verified a corrected dialog-size defect.
The scoped design detector returned no findings; the fresh finish review returned
`ship` for the supplied synthetic captures and UI source, with delegated controls
source-reviewed rather than visually captured open.

Fixtures used synthetic accounts and a fresh loopback database, called no models
and did not access production. Full suites, authenticated provider execution,
installer packaging and production promotion were NOT RUN for this change.
The changes are local on `codex/mico-workflow-concurrency-20261105`, based on
main `6420234`; no commit, push, shared migration or deployment is implied.
Evidence is retained in `outputs/mico-workflows-acceptance-20261105/` in the maintainer's
workspace. Other agents' original checkouts and changes were retained.


## Mycellios creation controls and account-safe proxy (local, 2026-11-12)

The creation UI keeps its existing layout and adds modality-specific advertised
voice/duration controls, bounded batch/rerank/text-evaluation inputs and local PCM
preparation. Media RPC credit/recovery operations now require the loaded viewer;
uncertain requests retain their original key and use status only. Explicit free
and paid confirmation remain separate from recharge checkout.

The 16 creation/proxy tests and API/web incremental typing passed locally through
the shared scheduler. The real component was rendered at 1280x1000 and 390x844 on
localhost5192 with catalog/quote-only intercepted RPC fixtures. No execute,
checkout, page error or horizontal overflow occurred. This qualifies the local
surface, not live generation or billing. The native managed coordinator remains
in the separate english-catalog task checkout and was NOT overlaid here. No
API/worker restart, active DB migration, keys/flags, real payment, inference,
production deployment, commit or push was performed. Hifa and Cadencia changes
remain intact. Evidence and recoverable pre-change files are under the
abierta-y-conectada-al-stack-local task outputs.


## Collapsible Marketplace navigation (local, 2026-11-12)

Marketplace has one persistent header toggle on desktop and mobile. Collapsing
hides only its menu and releases the full sidebar width; the selected page/app
stays mounted. A device-local preference restores the choice when reopening the
Marketplace. The same button remains focused for keyboard use; Back to chat and
native caption-control clearance remain available. New labels are translated in
English and Spanish.

Three focused behavior tests passed (draft/mount/focus preservation, preference
reopening and blocked browser storage), and incremental web typing passed through
compilar.ps1. A real browser rendered the production Marketplace/HostedWebs
components at 1280x900 and 390x844 with read-only synthetic catalog/cover RPCs:
280 pixels were released on desktop, reload preserved the collapsed choice,
keyboard and mobile toggles worked, and no page errors or horizontal overflow
occurred. The design detector returned no findings. Evidence is in the task
outputs: marketplace-collapse-proof.json and marketplace-collapsed desktop/mobile
screenshots. No live account/app data, payments, server restart, release build,
commit, push or deployment was involved. Native physical window qualification
and complete suites were not run for this scoped UI change.


## Creator-owned covers inside apps (local, 2026-11-12)

Catalog cover edit controls were removed. Community app creators now open their
app editor and choose Carátula to upload a raster image or explicitly request an
image from an assigned Mico. Applying a candidate changes only the private draft;
Save and explicit Publish retain the existing CAS and ownership boundaries. One
validated reserved raster asset is included in the immutable published bundle.
The public catalog returns only its fixed path and revision, so other accounts
see the published cover without accessing private artifact IDs or draft source.
Built-in apps expose no user cover editor; historical personal cover artifacts
remain private and their history is preserved. Legacy appCovers.set now requires
the app's creator and Space both before replay/upload and within the transaction.

36 focused tests passed across cover authorization/storage, bundle admission,
cover generation/apply UI, editor synchronization and Store integration; API/web
incremental types passed. The real isolated PostgreSQL hosted-web verifier passed
11 checks, including non-owner/cross-Space denial, encrypted drafts, immutable
public covers, deferred draft changes, revision-pinned static delivery and
withdrawal/deletion. Its runtime role had no superuser or RLS bypass privilege.
The actual Store/editor/cover components were checked in a browser with synthetic
RPCs: no catalog edit controls, the creator can apply/save inside the editor,
no automatic publication or personal-cover save occurs, and another account
sees no Edit or Carátula control. No page errors occurred; design detector had no
findings. The subsequent shared-header change was preserved, duplicate line
endings normalized without dropping content, and web types/browser flow passed
again on that combined source.

The visual server was recovered on 5192 after it stopped. Before reloading the
local API, a read-only activity check confirmed no running/queued runs and zero
locked worker jobs. The existing local backend's SIGTERM handler was invoked for
a graceful shutdown, then the same project-local launcher restarted it. API and
worker readiness returned healthy. A post-restart read confirmed the same
1 user, 1 Space, 5 Micos, 29 messages, 3 artifacts and 24 runs, including all
3 waiting_input conversations. No debugger listener remains. The updated
permission checks and cover projection are loaded in the local backend.

Receipts/capture: task outputs author-app-cover-ui-proof.json,
author-app-cover-desktop.png, author-cover-local-restart-proof.json, and the
Agent outputs/hosted-webs-db-receipt.json. All accounts/app data used by behavioral
checks were synthetic and isolated. No user app was published, no paid model or
payment was run, no live/production schema migration, commit, push, release build
or deployment occurred. Full suites and physical multi-device acceptance were
not run for this scoped feature.


## Cadencia simplified editor (local, 2026-11-12)

The loaded view now uses one preview column, time saved and one Create/Download
flow. Cut review and waveform are inside Revisar cortes, closed initially; codec
and detection options remain under Más ajustes. Selecting a cut reveals its
Original/Con el corte audition controls. Exact bounds are inside Ajustar este
corte, displayed in seconds at 0.001-second precision. Original/Edited comparison
appears only after rendering. Vowels still require explicit individual opt-in;
file/account scoping, source preservation, validation, cancellation and result
invalidation remain intact. The existing shared Hifa header was preserved.

20 focused Cadencia tests passed across signal/state, close/cleanup, audition,
export blocking and the new seconds-precision control. Incremental web typing
passed. Actual production components were checked in a browser at 1280x1000 and
390x844 with read-only synthetic Store RPCs. The real local demo imported and ran
its DSP worker; review/waveform were initially hidden, mobile had no horizontal
overflow, auditioning the possible vowel left it unselected, manual opt-in and
precise time editing worked, and Original/Edited toggling remained available.
The actual downloaded MP4 was re-imported successfully. No page errors occurred;
the design detector returned no findings.

The independent media verifier inspected the actual files: original 10.88 s,
export 7.722667 s after explicitly opting into all five demo cuts, both 640x360
with 48 kHz audio, retained audio/video tracks and A/V end difference about 23 ms.
Default selection still preserves the possible vowel and proposes four pauses;
the all-cuts export is a test choice, not a new automatic default. Evidence is
in task outputs cadencia-simple-browser-proof.json, cadencia-simple-desktop.png,
cadencia-simple-mobile.png and the actual original/edited MP4s; the independent
receipt is Agent outputs/cadencia-export-receipt.json.

No real user file, recording, cloud upload, paid inference, account mutation,
server restart, commit/push, production deployment or release build was involved.
Full suites, physical microphone/device acceptance and word-level accuracy were
not run or claimed; the demo remains synthesized media.

## Notification delivery and cross-platform qualification (2026-11-12)

The notification candidate is isolated on feat/native-push-20261112, based on main e3984781c622b9959f56c5037b9b161047c1addb. No release, production migration, installer update or mobile distribution has been performed. The earlier offline results below predate the new native Android transport and do not qualify that candidate.

- Reviewed the reference app at cf722a157dccbaa8ba18e0f49444eb07ce7e92d0: native desktop retention/clicks and OS settings, account/agent levels, APNs/FCM mobile registrations and foreground policy. Mycellios reuses its existing Electron, Web Push and Expo adapters; this is not a claim of identical sealed mobile transport or cross-device delivery acknowledgement.
- Added bounded native-main Desktop delivery, internal-chat click validation, account/window cleanup, fixed OS settings links and the stable Windows installer identity. Older Desktop builds keep browser delivery. Native binaries were not rebuilt or physically qualified.
- Web enrollment now checks the real subscription and VAPID identity, reconciles periodically, falls back to local delivery after failures, rotates unowned subscriptions and supplies expected account identity. Account filtering and preview privacy now apply to native mobile as well as Web Push.
- The additive mobile_push_devices migration preserves legacy rows and supports up to 20 encrypted mobile registrations per account. Unsubscribe revokes only the current session. API and worker must be released together. The developer database has not been migrated or restarted for this task.
- Mobile boot/resume never requests permission; settings provides explicit opt-in on iOS and Android. Android initializes the stable channel. Async registration pins its original session and endpoint. Configuration failures are visible on an explicit request.
- Actual isolated PostgreSQL testing exposed a pre-existing non-UTC session comparison bug. Native and web push session checks now compare UTC timestamp fields explicitly in UTC. The qualification script applies the actual feature migrations with a non-superuser, non-bypass runtime role in Europe/Paris, verifies Web Push registration/presence/renewal/expiry and passes 9 session/multi-device/RLS tests.
- Affected offline tests: 138 unique tests passed (including mobile settings, explicit sign-out and worker-binding cleanup). The broader 31-test authorization suite was discovered but skipped without its full database harness. Full CI, full suites, release builds and device delivery are NOT RUN.
- The local browser shows the new Spanish notification settings and accepted a synthetic test request; that is not proof of an OS banner or phone delivery. Local VAPID background push is not configured. No phone was connected through ADB. macOS/Linux/iOS/Android physical delivery remains unverified.
- The candidate adds direct Firebase HTTP v1/data-only push to the distributable Android WebView host, separate from Expo. Native account/epoch checks, fixed-origin session registration, background Application initialization, session renewal, OS permission/settings, persistent deduplication and internal chat destinations are implemented. New FCM tokens never enter legacy Expo rows or the renderer bridge. Added OAuth/transport, account/project admission, database transport ownership and plain-Java payload/navigation tests are pending execution. Firebase provisioning, production secrets, migration, durable signing and actual delivery are separate release gates.

Evidence: outputs/notifications-reference in the task workspace. No subscription endpoints, bearer tokens or notification content were logged as evidence.

## Local Desktop approval continuation qualification

Approval/takeover checkpoint continuations retain their parent run and project
identity while using a stable checkpoint hash for relay fencing and native
receipts. Two new regressions reproduced the former duplicate-start rejection;
48 focused relay/runtime/engine/API tests pass after the fix, including the real
HTTP native host with a fixture engine. The Desktop build passes and the local
native app and API/worker were restarted with the same profile and database;
authenticated relay polling and readiness were checked. Existing waiting chats
and messages remain present. No paid inference, failed-turn replay or production
deployment was performed; this is not a live-provider approval acceptance claim.

## Cadencia compact editor local qualification

The loaded editor groups the file toolbar, preview and editing/export panel in
one bounded workspace. Container width selects two columns or a stacked layout;
cut rows are left aligned and expose audition/precise bounds only on selection.
Waveform and detection details remain folded. Four affected UI tests and web
incremental types pass; the layout detector reports no findings. Browser checks
at 1280 and 390 pixels exercised the actual synthetic-demo import, acoustic
analysis, explicit vowel opt-in, 0.001-second editing, render, A/B, real download
and re-import (640x360; 7.722667 seconds with the demo vowel explicitly selected).
No external media processing, paid provider call or deployment was used.

## Managed AntSeed provider - local preparation, 2026-11-12

The active local-unified checkout includes the opt-in managed purchase/wallet
boundary and an AntSeed text backend behind the Mycellios provider. AntSeed is
the default selected upstream; OpenRouter needs explicit operator selection.
The adapter uses the operator's dedicated buyer sidecar, pinned seller/service/
provider, authenticated price caps and attributed spend; no customer BYOK
credential is used. Quotes reserve the existing shared Credits wallet and settle
actual attributed USDC cost plus configured supplier funding costs and 4 percent.
Late signed receipts have account-scoped, idempotent, GET-only recovery, including
when retrying the same compatible chat. Source/control secrets stay server-side.

Validation status: incremental native types passed; isolated PostgreSQL 17.11
wallet/referral suites passed 54 tests in two files. These include AntSeed's
one-promotional-Credit flow, actual signed-spend fixture plus 4 percent, overdraft
rejection before inference, idempotent replay, late receipt recovery after service
recreation, and recovery by retrying the same chat. The complementary six-file
managed unit batch passed 93 tests across six files. The existing
Agent connection/catalog/adapter/UI selection checks passed 65 tests before this
AntSeed adapter change. Remote offload was unavailable; it is not validation
evidence. The local runtime has no active operator AntSeed
buyer at ports 8377/8379 and no managed flags or keys were activated. Existing
AntSeed configuration location is awaiting operator configuration. No real paid
inference, user database migration, commit, push, merge or deployment occurred.
General AntSeed image/audio/video contracts remain unqualified by the text
adapter; they cannot silently use OpenRouter. See specs/managed-provider/spec.md.

## Detached island capsule - local validation, 2026-11-12

The native companion now uses a 212 x 32 px black capsule at default settings,
with the real Mico avatar at the leading edge and an idle greeting, activity or
question indicator at the trailing edge. Names/status remain in the accessible
label and expanded question panel. Companion avatar rasterization excludes
ornamental SVG rings and embeds bounded same-origin sprite images, fixing blank
or incomplete native thumbnails. Native avatar error fallback stays local.

Validation: 17 affected companion/IPC/publisher tests passed; incremental web
types and the Desktop build passed. A real browser exercised production companion
DOM/CSS for idle/working/questions (212 x 32 in all three), expansion and Later,
and rasterized four real avatar variants with visible colored pixels and no
page errors. The rebuilt companion CSS/JS hashes match their source files.
The normal local Dev launcher started the app with the preserved profile; the
Mycellios Island native window was observed , width/height preferences
remain 100 percent. Windows Computer Use capture was unavailable, so the visual
captures are browser-renderer evidence, not a physical desktop screenshot.
No production deployment, paid inference or saved permission answer occurred.

### Local browser expert earnings qualification (2026-11-12)

Account-funded browser expert stages are implemented behind an explicit coordinator
opt-in and private owner-applied PostgreSQL schema. They bind signed live worker
sessions to authenticated payout accounts and independently verify the full bounded
SwiGLU output before atomically settling the buyer debit and contributor credit.
They are separate from native physical-network evidence. Benchmarks and failed or
unavailable workers receive no credits; recovery cannot replay or duplicate payment.

An actual browser WebGPU run on loopback completed one synthetic-weight expert-stage
request. Its isolated fictional ledger debited 0.001040 Credits, credited the worker
0.001000 and retained 0.000040 as the 4% service fee. Pausing disconnected the worker;
a subsequent dispatch was rejected and both balances remained unchanged. This is
real GPU execution and database settlement with test money, not a pretrained full
chat model, a customer workload, production income or multi-host qualification.

Focused validation: 12 isolated PostgreSQL economic/auth/recovery tests, 11 native
reference/hub tests and 54 Agent contribution/account/wallet tests passed. Incremental
native/runtime/Agent component types, structure, component boundaries and architecture
passed. Full suites, release builds, external supplier requests and deployment were
NOT RUN. No funds were spent or customer balances written.

The local profile is now linked through the dedicated Dev OAuth client. The production
wallet allowlist admits the production OAuth client only, so an actual customer
balance/payout remains unverified in Dev. Production trust/configuration was not
modified. General chat-model decoding and live network admission are not qualified
by this local expert-stage proof. See specs/agent-browser-contribution/spec.md.

### Complete browser model and earned-credit pilot (2026-11-12)

The earlier expert-only qualification now has an additional complete pretrained
GPT-2 124M int8 path. Its revision-pinned tokenizer, all transformer layers and
language head run in a browser Web Worker on CPU/WASM. Trusted regeneration runs
in a separate terminable Node Worker; exact token IDs, signed session ownership,
visibility and fixed deadlines gate settlement. Browser/Node event loops remain
available for pause, heartbeat and cancellation. This is an explicitly enabled
small text-completion pilot (128 input / 32 output tokens), not a tools-capable
agent, WebGPU text acceleration or qualified serving of every model.

Real browser qualification on the final worker path completed 24 output tokens
from 8 input tokens. The isolated fictional buyer paid 0.001664 Credits, the
contributor earned 0.001600, and the 4% fee was 0.000064. A second 12-output-token
job paid 0.000884 and earned 0.000850. The resulting earned balance was 0.002450.
The same idempotency key replayed in 8 ms without another computation or credit.
A new generation cancelled in flight by pressing Pause was released without
charge or award; later work while paused returned 503, with both balances and
zero outstanding holds unchanged. Cold end-to-end settlement was 17.709 s for
24 output tokens, including asset/session preparation and independent checking;
a warm 12-output-token HTTP request took about 3.8 s. These are local pilot
observations, not throughput/production latency promises.

Focused worker packaging passed with an approximately 178 kB worker JS bundle;
the fixed ORT/WASM files are served separately from the lockfile-pinned package.
The dedicated Dev OAuth account link remains intact, but production wallet trust
still excludes the Dev client. Thus no real-account income, cash earnings,
production payouts or customer ledger writes were qualified. No supplier inference,
blockchain operation, real spending or deployment occurred. The dedicated standalone
reference cancellation probe was NOT RUN: its optional queued job never acquired
resources. Integrated trusted reference generation and in-flight browser cancellation
were observed; reference termination and late-exit behavior have scoped unit tests.
Full suites and full release/Agent builds were NOT RUN. The explicit loopback
harness and read-only evidence capture live in scripts/qualify-browser-inference-local.mts
and scripts/capture-browser-inference-local.mts. See the browser contribution spec.

### Welcome credit default verification (2026-11-12)

Verified account provisioning already grants exactly 200,000 promotional
microunits (0.20 Credits, USD-equivalent) through grantWelcomeCredits, after the
coordinator creates the authenticated account. The deterministic welcome_v1
ledger id prevents duplicate grants during concurrent sign-ins, refreshes and
lost responses. The welcome grant has no expiry and is separate from earned
credits and the existing 14-day referral reward. No UI fallback creates balance.
The local PostgreSQL suite now verifies the default, per-account isolation,
verification requirement, twenty concurrent attempts, repeated sign-in and
referral coexistence. This verifies local policy; it does not publish the code,
change production OAuth trust or create real customer grants.

### Local own-account wallet access (2026-11-12)

The Dev profile can now read its real canonical wallet through an account-owned
personal Mycellios connection, encrypted server-side. The official account's
normal SSO renewal was used to issue that personal connection; its canonical
subject was matched to the issuer-bound local account before persistence. The
production OAuth trust allowlist and service configuration were not changed,
and no production OAuth client secret or operator model key was copied to Dev.
This resolves wallet/model access for the qualified local profile without
admitting the dedicated Dev OAuth client to production trust.

The actual local sidebar balance matched the canonical wallet RPC, and the
Mycellios selector exposed the credit-funded managed AntSeed text model. Saved
funding headers and existing main-model choices were preserved. Reconnecting an
existing owned key now avoids unnecessary SSO renewal; issuing a new key still
requires the linked trusted SSO session and owner-scoped secret checks.

Validation: 97 focused Agent access/catalog/adapter/sidebar tests, API incremental
types and 43 managed-purchase tests on isolated PostgreSQL 18.6 passed. The real
account balance did not change across connection verification. No paid inference,
real charge/settlement, top-up, release build or deployment was run. This does not
qualify real-account browser contribution payouts: those still require canonical
SSO contributor authorization, which a personal model key does not substitute.

### Compact update notice and automatic idle policy (2026-11-12)

The existing Desktop sidebar update surface now uses one compact gold notice
with actual download progress, a phase-dependent action and retry/cancel states.
It respects light/dark color schemes and reduced motion and unmounts inactive
progress UI. The existing native updater retains official origin, package size,
SHA-256, attachment-policy, renderer acknowledgement and work/draft/call guards.

Eligible fresh packaged Windows profiles default to automatic download and idle
installation; saved manual opt-outs are preserved. A cancellable fifteen-second
grace period requires fresh native and renderer readiness. New work, unsaved
state or a changed release resets it; postponing defers this release rather than
disabling future updates. Corrupt or unreadable preferences disable automatic
installation. Development, disabled updates and system-installer-only platforms
retain their existing restrictions. Existing users can enable installation in
Settings / Updates without changing other preferences.

Local validation: 86 focused policy/staging/catalog/UI/readiness tests plus 9
Windows helper tests passed, as did Desktop/web incremental types. Windows helper
qualification used controlled temporary fixtures, not the installed user app.
Browser previews exercised the actual presentation components using a clearly
labelled inert bridge; no real installer was launched from that preview. The
local frontend was restored and verified serving HTTP 200. Full release builds,
full suites, actual installed-app upgrade and deployment were NOT RUN. This does
not change browser/server deployment policy or publish an update artifact.

### Browser earnings binding and readiness (2026-11-12, local only)

The sidebar now checks the same-origin browser coordinator's public contribution
capability before loading a compute model. Payout binding is cached only after
confirmation; transient failures retry at most three times, with cancellation on
pause, account changes and unmount. Permanent failures pause compute. Activity
and verified-wallet notifications require the confirmed binding; errors never
mint or replace the authoritative balance. The API retains sanitized upstream
401/403/404/409/501 classifications without exposing worker or account secrets.

Live local diagnosis: the configured loopback worker at 5194 is the legacy matrix
qualification service and has no paid-inference capability route (404). The
canonical coordinator also returned 404 for browser inference discovery. The
owned account endpoint remained accessible. The UI therefore correctly remains
paused and reports service unavailability instead of claiming an account-link
failure or earning credits. The actual browser retry was checked, stayed paused
and preserved the balance. This does not qualify real-account payouts: publishing
the paid-inference service and trusted SSO contributor authorization remain
outstanding. No fixture ledger has replaced the user's wallet.

Validation: 50 focused Agent UI/capability/API tests and 2 coordinator capability
and user-only binding tests passed. API, web and root incremental TypeScript
checks passed. The root check also required preserving absent email-verification
metadata as optional and fixing the browser text contract's ESM import suffix.
Full suites, release builds, spending, real paid inference/settlement, commits,
pushes and deployment were NOT RUN. Screenshot and local diagnosis receipt are
stored in the task outputs.
### Server connection controls and scope boundaries (2026-11-13, local)

ServerConnections now offers a persistent menu/rail selector, cascading actions,
current-account notification policies and bounded mute durations, browser saved
connections and device-local connection identity. Native identity IPC admits only
the owned main frame, validates known records and retains transactional saves.
Existing task/draft/call guards and origin-specific sessions remain in force.
Browser URLs carry no account data; opening another connection preserves the chat.
ServerConnectionDialogs is hosted once by Shell, survives responsive rail removal,
keeps drafts and fences closes by request ID; account changes dispose the form.
Loaded /agent/app targets normalize to their saved /agent connection identity.

Validation: 144 focused tests passed in 14 files; three POSIX-only setup storage
permission/symlink tests were skipped on Windows. Web and Desktop incremental
TypeScript passed. Local browser qualification covered cascading keyboard menus,
menu/rail roundtrip, identity persistence/reload, dirty-form protection, 390px
layout continuity, authenticated notification reads and adding/removing a loopback
connection without opening it. Authoritative wallet balance remained unchanged.
The design detector returned no findings for the reviewed components.

These controls do not implement the reference app's complete shared server administration.
Vault, server members/roles, administrative audit, shared identity/defaults,
transfer, browser profiles and hosted-server lifecycle need their own authorized
backend and product scope. Existing account/Space tools are not relabelled as
server capabilities. Device-local names/colors do not change shared identity.
The task output comparison records every upstream ServerSettingsModal section.

A Desktop bundle was built during development; no final publication artifact or
installer was generated. Native visual acceptance was not certified because the
desktop controller could not activate the Dev window. The physical checks above
are local browser checks. Two real authenticated servers, paid inference, full
suites, commits, pushes and deployment were NOT RUN.

### Automatic cross-platform installer publication (2026-11-13)

Desktop **0.3.50** is published for Windows x64, native Apple Silicon and Intel
Mac, Linux DEB and Fedora RPM. Android **1.3.50**, versionCode **103050**, uses
the same integrated source, `2d852347329356138245007abcd65c45833c3efd`.
The immutable release is [desktop-v0.3.50-windows-preview](https://github.com/Mycellios/mycellios/releases/tag/desktop-v0.3.50-windows-preview).

All native packaging jobs and the publication job passed in
[run 43401878664](https://github.com/Mycellios/mycellios/actions/runs/43401878664).
Its original public-range check failed on cold-edge HTTP 200 responses; that
failure is not reported as passing. The current bounded verifier subsequently
passed [public health run 43411106281](https://github.com/Mycellios/mycellios/actions/runs/43411106281),
checking the published source, catalog hashes/sizes, original Android signer and
six actual 1024-byte HTTP 206 downloads without rebuilding or republishing.

Windows qualification installed fresh and upgraded isolated legacy profiles,
preserving five drafts and task markers, and checked packaged startup. Linux
qualification included the Fedora installation. Each native Mac qualified its
relocated local server, schema migrations, signup, skill restoration, clean stop
and restart retaining data, two packaged launches, strict deep ad-hoc signature
verification and the final read-only DMG. Android compiled the current shared
web assets and native package with focused web/Java checks; its original signing
key remained on the signing host.

The production publisher promoted this set automatically at 10:30:56 UTC,
retaining previous immutable packages and the recoverable catalog journal.
Its enabled timer is healthy. The deployed publisher SHA-256 is
`2c4ccf091e3ec6804f715cc11961fc4528d52abdd387be9090e39e0a8096d508`, matching
automation revision `069c58728c0ef5d59d3696d74cad0dcbfe38d145`. That revision adds
bounded cold-range retries; exact status, size and bytes remain required.
A new Desktop version on validated main triggers the common platform matrix
and publication. Existing-release health checks have a separate read-only
workflow, so verification does not require another native build.

Physical-device installation, Internet-origin OS approval prompts, live paid
inference and the paused full suites were **NOT RUN**. Windows and Mac previews
remain manual-install releases; ad-hoc Mac integrity is not notarization.

### Desktop restart request recovery (2026-11-13)

- PRs #270 and #271 preserve native and renderer readiness guards while fixing
  asynchronous installer handoff recovery. A failed helper leaves its verified
  package staged, clears obsolete waiting flags and defers unattended retries for
  that release. The sidebar retry requests installation instead of rechecking an
  unchanged feed. Restart now transfers the queued idle intent before requesting
  the same manual controller, so a late acknowledgement or a failed forced
  handoff cannot revive another queued restart.
- The private handoff-error.json records only bounded process facts when the
  launcher exits without logs. The original maintainer-session launcher failure
  was not diagnosed conclusively; no owner-profile upgrade or forced exit was
  performed during this investigation.
- Local focused controller/preferences/helper fixtures passed through the shared
  scheduler, including real Windows helper processes with synthetic installations.
  The 20 policy tests cover forced ownership, late acknowledgement, asynchronous
  failure, newer-release recovery and unsupported packages. PR CI passed for each
  integrated fix; native workspace acceptance passed for PRs #270 and #271.
  Full suites remain paused. These checks do not qualify a physical owner-session restart.
- PR #272 retains strict codesign verification, reports bounded error details and
  retries the identical check once only on an explicit ETIMEDOUT. Invalid signatures
  and repeated timeouts still fail. The 8 focused tests passed. A separate read-only
  Intel runner verified the hash-pinned public 0.3.50 DMG (run 43423055993): strict
  integrity passed in 41.109 seconds; Gatekeeper rejected its ad-hoc trust as expected.
  That diagnostic did not install or execute the app and does not qualify 0.3.52.

- Desktop **0.3.52** (Windows, Linux DEB, Fedora RPM, Apple Silicon and Intel)
  and Android **1.3.52**, versionCode **103052**, were built from
  `2de17be32117f032caaabd5d6716a482abb9b1c0`, tree
  `8f08ab520bce9b2357a3626a189d3fb778d074cb`, retaining the concurrent built-in
  provider change from PR #269. All native jobs, publication and real public
  catalog/download verification passed in run
  [43422807211](https://github.com/Mycellios/mycellios/actions/runs/43422807211).
  The five stable latest Desktop links also passed exact 1-KiB HTTP 206 checks.
  Android retained its original signer
  `55121c1851944597566e2ccd0f87590cf2fa7e36acded7c8003627edcb39016c`.
- The existing production publisher promoted that release automatically; its
  service returned success and its timer remains active. Earlier versioned files
  and the publisher's rollback mechanism remain in place. The prior 0.3.51
  attempt stopped at the Intel DMG signature gate and was not published; do not
  count that older workflow as passing.
- Physical owner-device upgrades, Internet-origin approval prompts, paid inference
  and full suites were **NOT RUN**. A qualified Windows installer was downloaded
  and hash-verified locally with its Internet zone evidence retained, but not
  executed. The installed owner profile remained at 0.3.46; Windows UI automation
  returned Access denied, so that real upgrade and restart remain unverified.

## Concise conversational replies — 2026-11-17 (not deployed)

Reviewed the reference app's current `src/backend/agent/developer-instructions.ts`: result
first, brief default, internal coordination kept out of ordinary user replies.
Mycellios already had short-answer guidance but left a recognized style block
buried in the instruction body. The shared native/Pi preparation now refreshes
exact known historical host blocks and places one selected current style last,
without rewriting owner instructions or choosing a new model. Ordinary status
replies ask for result, blocker and necessary next action. Teammate reports and
corrections are summarized rather than echoed; explicitly requested deliverables,
approvals, costs and important failures remain intact. No text truncation or
post-generation rewrite was added.

Remote validation passed: 10 style/Mico preference tests, 37 native/append-only
runtime tests and incremental adapter types. These are synthetic regressions;
no real DeepSeek/reference app output comparison or paid model call was run. Full
suites and deployment were not run. Existing referral changes remain preserved.

### Standalone GGUF comparison baseline

Historical direct-server observations on a 24 GB RTX 3090, **not Engine
qualification**. Muse Q8 unified 573440 with DFlash2 completed 12/12 short
requests of 192 tokens in 14.53 s, 158.52 tokens/s aggregate including prefill,
4.33–9.19 s to first token and 19.7–36.3 tokens/s per decoding stream. One
request reached 144.2 tokens/s. A 561686-token input took 823 s to read without
reported truncation. Answer correctness was not verified. CPU Qwen Q4 generated
96 tokens at 7.02 tokens/s. Only 2560 input tokens of a 250000-token test were
processed at 23.19 tokens/s before cancellation. Neither full long-context
accuracy nor performance through the Engine route has been established.
