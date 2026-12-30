# NPC relay

The Unreal palace asks the language model of this server through a small program on the same PC.

**Why.** Files of a game can be opened by everybody who gets the game, so a key inside them is a published key.
The relay holds the private half (Ed25519) in a folder outside every project and signs each question.
The server knows only the public half: `KEYS["unreal"]` in `backend/services/npc_callers.py`.
Signed questions have a share of their own (60 a minute, `NPC_UNREAL_LIMIT`). Without a valid signature the general share for unsigned callers applies (20 a minute).

**Start** (Node 22 or newer, no packages to install)

    node relay.mjs                                          without a key, 18 questions a minute
    node relay.mjs --keys <folder outside every project>    with the key, 55 a minute

The first is enough for a handful of characters and creates nothing. The second makes the key file when there is none.

It listens on 127.0.0.1:5217 only, starts once however often it is called, and ends after 20 minutes without a question (`--idle`).
It refuses to keep a key in a folder that belongs to a repository or an Unreal project.

**Ask**

    POST http://127.0.0.1:5217/chat?for=talk     somebody speaks to the player (goes first)
    POST http://127.0.0.1:5217/chat?for=life     what a passer-by does next
    x-tv-life: 1

The body is that of `/api/npc/chat`. `200` brings `{ response, npc_id, ms }` and always real words of the model.
Everything else (`503` with `busy`, `limit`, `silent`, `slow`, `unreachable`) means: carry on by the rules, show nothing.
Two questions run at once. `for=life` is given up after 20 s in the queue, `for=talk` after 25 s.
`GET /health` tells in `share` whether the server took the signature (`unreal`) or not (`guest`); `null` means nothing was asked yet, or the server is older than this code.

**A new key.** Delete the key file, run `node relay.mjs --keys <folder> public`, write the printed public half into `KEYS`, deploy.
To shut the relay out, empty that entry.

**A build that is given to others** must not contain the relay or its key. Such a build asks a server where its player is signed in,
and that server signs, as the palace website does already. The question and the answer stay the same, only the address changes.

    node --test relay.test.mjs      tests without the real server
    node sample.mjs                 real questions, with times
