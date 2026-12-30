// Asks the real language model through the relay: node sample.mjs [port]
// Shows whose share was used, how long an answer takes, and what a good question looks like.
const at = `http://127.0.0.1:${process.argv[2] ?? 5217}`;
const who = 'You are Maya, 24, from Brazil, visiting Gyeongbokgung Palace in Seoul with your friend Leo. You are curious, talk fast and love taking photos. You know no more about the palace than a normal tourist: never state years, kings or legends as facts.';
const choose = `${who}
Decide what you do next. Answer with one line of JSON and nothing else: {"do": one of ["walk","photo","sit","talk","look","leave"], "to": one of ["hyangwonjeong","gyeonghoeru","geunjeongjeon","bench","Leo"], "why": "at most 8 words", "say": "at most 12 words, or empty"}`;
const talk = `${who}
Answer with your own words only, one or two short sentences, in the language of the person who speaks to you.`;
const ask = async (kind, name, system_prompt, message, history = []) => {
  const from = Date.now();
  const res = await fetch(`${at}/chat?for=${kind}`, { method: 'POST', headers: { 'x-tv-life': '1' }, body: JSON.stringify({ npc_id: 'sample', npc_name: 'Maya', npc_role: 'visitor', system_prompt, sender_name: 'Guest', message, history }) });
  console.log(`\n${name}  ${res.status}  ${Date.now() - from} ms\n  ${JSON.stringify(await res.json())}`);
};
// "▶" as the message keeps the server from tying the answer to one language; the situation stands in the history.
const now = (text) => [{ role: 'user', content: text }];
await ask('life', 'what next (1)', choose, '▶', now('It is 14:10, sunny. You have walked for 25 minutes and seen Geunjeongjeon. Leo is beside you and says he is tired. A free bench is 10 m away.'));
await ask('life', 'what next (2)', choose, '▶', now('It is 14:40, sunny. You have rested. Your phone has 60% battery. You have not seen Hyangwonjeong yet, 200 m to the north. Leo is taking pictures of a magpie.'));
await ask('talk', 'player, Korean', talk, '안녕하세요! 어디가 제일 좋았어요?');
await ask('talk', 'player, English', talk, 'Hi! When was this palace built, and which king loved this pond?');
const from = Date.now();
await Promise.all([1, 2, 3, 4].map((n) => ask('life', `four at once (${n})`, choose, '▶', now(`It is 15:0${n}, cloudy. You stand near Gyeonghoeru, which you find beautiful. Leo asks what is next.`))));
console.log(`\nfour together: ${Date.now() - from} ms`);
console.log(await (await fetch(`${at}/health`)).json());
