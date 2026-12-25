# Words in advance

A way to write faster when the layers of a model are divided between nodes and
few chats write. The first node guesses the next words and sends them behind the
pending ones, so the nodes work at the same time instead of in turns.

Status: the Python runtime implements it, off by default. The planner
configuration can turn it on for a private route. Measurements are in
[Status and evidence](../../docs/STATUS_AND_EVIDENCE.md#words-in-advance-2026-12-24)
and the options in
[Development](../../docs/DEVELOPMENT.md#words-in-advance).

## Why

Each word needs every layer, one after another. With four nodes and one chat, one
works and three wait. With two chats, two still wait. Dividing a model between
more nodes makes room for bigger models, but a single answer is no faster.

The engine could already verify several guesses at once, in one bigger batch. On
a CPU a batch of four words takes more than three times as long as one word, and
a bigger batch may round a tie differently. That gained little for free text.

## How it works

1. A word leaves the first node, called the root. The root guesses the word that
   follows, and sends that one too, alone, like any other word. It continues up
   to the words that fit in a complete trip, or to a lower limit of the operator.
2. The answers return in order. When a guess was right, its own answer is
   already close: it arrives one node later instead of one complete trip later.
3. When a guess was wrong, the root tells the nodes to forget it and what
   followed it, and sends the right word at once. The answers to the useless
   words are ignored when they return.

With *T* for a complete trip, *t* for the slowest node and *p* for how often a
guess is right, a word takes about *p·t + (1 − p)·T*. With four equal nodes and
half of the guesses right, that is 63 % of the time without guesses.

## Where the guesses come from

- **Text that repeats.** The root looks for the last words in the prompt and in
  the answer, and proposes what followed them before. It costs nothing. It is
  often right when a document or a program is edited.
- **A small model.** A complete model with the same tokens runs beside the root,
  in its own process. It reads the last 256 tokens of the prompt while the route
  finishes it, so the first word is not delayed. It must guess a word in less
  time than a node takes for its part. Behind a larger model that time is longer,
  and a better small model fits.

The source that has been right more often guesses each word.

## When a guess is sent

The root also computes its own layers, so a guess occupies it. If the answer
that refutes it arrives meanwhile, the right word has to wait. The root measures
its own time, a complete trip and the slowest node. It sends a guess when it
will be free again before the next answer, or when the expected gain is greater
than the expected wait. It never sends an end of text or more words than were
asked for.

The words of all the requests share the route. None of them waits while they are
fewer than the turns of the slowest node that a trip lasts. With more, each one
delays the others. So the root adds up how many words on the route will probably
count, and sends one more only when the route then finishes more of them in the
same time. The guess that may save more time goes first, whichever request it
belongs to. No guess is sent while a prompt is being read.

## What stays exact

Each word travels alone in the same frames as without guesses. Every node
computes exactly what it would have computed later, on any backend, so the
answer is the same, with or without sampling. Only the order in time changes.

## One node or several

Divide a model because it does not fit in one node, not to write one answer
faster. A node with the complete model makes no trips. With as many threads in
each node and Qwen3-14B, two nodes with guesses took as long as one node for free
text, and 1.3 to 1.4 times less when a program was edited.

The complete model gains little with its own guesses on a CPU, because a batch of
two words takes 1.8 times as long as one. In a route, each guess uses a node that
would be waiting.

## What it costs

- **More total work.** With free text, about half of the guesses are useless.
  They use nodes that would be idle, but they use energy too. The answer bills
  the words that the user gets, not the guesses.
- **Nothing to gain with many requests.** With about as many requests as nodes,
  all of them already work at the same time, so the root stops guessing.
- **Memory for the small model** on the root, for example 0.6 GB for Qwen3-0.6B
  in 8 bits, and some CPU threads.

## Turning it on

- Only the root takes part. The other nodes need no new version, and nobody
  receives anything new about the user.
- An older root does not know the option and its server would not start. Turn it
  on only when the root runs a version that has it.
- When the option is not used, the launch keeps its identity, so running routes
  are not affected.
- A plan that places the whole model on one node ignores it.

## Tried and left out

- **The confidence of the small model in each word.** It tells right from wrong
  well: half of the guesses of Qwen3-0.6B had more than 90 % and Qwen3-4B wrote
  96 % of those. But the average of each request already shares the route almost
  as well. A simulation with recorded answers and the real scheduler gained
  nothing with one request, 3 to 4 % with two and 1 to 3 % with three.

## Not done yet

1. **A lighter root.** The planner could give fewer layers to a root that also
   runs the small model. In a test with two nodes and three threads in each one,
   17 and 23 layers instead of 20 and 20 saved up to a tenth of the time.
2. **A second alternative for the same word.** It would help on longer routes.
3. **The small model in automatic routes.** The launcher only turns on the
   guesses of repeated text. The package of the small model has to reach the
   root like the other packages.
