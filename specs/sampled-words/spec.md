# Words drawn by the last node

An ordinary chat does not always take the likeliest word: it draws one at random
among the likely ones. That is what the temperature of a request means, and the
public API sets it to 0.7 when a client says nothing. When the layers of a model
are divided between nodes, the last one now draws each word.

Status: the Python runtime implements it. It has no option: a route uses it when
all of its nodes know how, and the previous way otherwise. Measurements are in
[Status and evidence](../../docs/STATUS_AND_EVIDENCE.md#words-drawn-by-the-last-node-2026-12-24).

## Why

The first node, called the root, used to draw the words. For that, the last node
sent it the score of every word that the model knows. For Qwen3 those are
151,936 scores, or 608 kB for each word of the answer.

- **It broke routes.** The llama.cpp executor, which runs the quantized models,
  did not export the scores. A request with a temperature failed and took the
  route down with it.
- **It was slow.** Writing, reading and drawing took from 150 to 380 ms for each
  word on one CPU, without counting the network. The end of a prompt was worse,
  because the scores of all its words were sent.
- **It was ignored on one node.** A complete model on a single node always gave
  its likeliest words.

## How it works

1. When a request begins, the root sends a `SAMPLING` frame with everything that
   draws its words: a seed, a counter, the temperature, `top_p` and how many
   words the prompt has. Every node passes it on, and only the last one keeps it.
2. The last node scores the words, draws one and returns it in four bytes, like
   the likeliest one. For the root, both kinds of answer look the same.
3. In a retained chat, a turn without a temperature sends an empty `SAMPLING`, so
   the last node takes the likeliest words again.

A complete model on one node draws its words with the same code.

## The same words, whatever happens on the way

The number that draws a word depends only on the seed and on the place of the
word in the answer. So a word that is computed twice is the same word:

- after a wrong guess, with [words in advance](../lookahead/spec.md) or with
  verification in batches,
- on the route that replaces a broken one, even if one of them draws at the root,
- on one node or on several, as long as the scores are the same.

The method is also the previous one: a number from 0 to 1 falls on a word, and
each word takes a part of that range as long as its probability. With the same
seed, the root and the last node draw the same words. Only a number that falls
exactly on the border between two words could be rounded differently.

Words in advance therefore work for ordinary chats too. A guess is right when it
is the word that was drawn. The small model could also draw its guess, with the
same number as the last node, so that both tend to
[agree without talking](https://arxiv.org/abs/2408.07978). It is not worth it:
over 621 words of seven texts at a temperature of 0.7, the best version of that
idea would have been right 76.9 % of the time, and the likeliest word of the
small model was right 76.5 %.

## Nodes with different versions

`READY` says what a node and all those behind it can do, in a field that was
always zero. An older node leaves it at zero, and an older root does not read it.

- `declared`: it says what it can do. An older node does not.
- `draws_words`: the last node can score words and every other one passes the
  `SAMPLING` frame on.
- `copies_beginnings`: every node can begin a chat with a
  [copy](../shared-beginnings/spec.md) of what another one has read.
- `holds_several`: every node can work on several requests at once. One that ends
  a request before it begins the next keeps what arrives of the others meanwhile.

The root only sends a new frame when the whole route understands it, so nobody
has to know which versions run where. If the last node says that it cannot score
words, the root refuses the request with an error and the route stays up. That
is the case for the paged executor, the Magnitude LFM2 executor and the cells
that divide each layer between several computers.

`/health` lists the abilities of the route in `route_abilities`.

## Privacy

The owner of the last node learns the seed, the temperature and `top_p` of an
answer, in memory, until the chat is released. It already computes that answer,
so it learns nothing else about the text.

A client may choose its own seed to repeat an answer. A client that always uses
the same number would be recognizable, so the node receives a digest of that
number and of the prompt. The same request still gives the same answer.

## Not done yet

1. **Words drawn on the accelerator.** The scores are copied to the memory of the
   host first. That is cheap on the measured CPU nodes and was not measured on a
   GPU.
2. **Trees of guesses** return their likeliest words, so a request with a
   temperature does not use them.
3. **The executors that cannot score words.** On a single node they still ignore
   the temperature, as before.
