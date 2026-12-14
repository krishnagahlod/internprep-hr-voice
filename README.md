# HR Round in Hinglish (InternPrep AI)

A voice agent for practising a campus HR interview out loud. You talk to Meera, an AI HR interviewer, in English, Hindi or a mix. She runs a real HR round (about 8 minutes, 7 topics, follow-ups when an answer is vague). At the end you get each of your answers rewritten in clean spoken interview English, built only from what you actually said, with a button to hear it, plus numbers counted from your speech: talk time, pace, share of Hindi, filler words.

Built as a standalone piece that will be added to [InternPrep AI](https://internprep-ai.golash.in), a mock-interview platform for campus placements.

## How it works

```
browser mic ─▶ Silero VAD (in the browser) ─▶ /api/stt ─▶ /api/chat ─▶ /api/tts ─▶ speaker
              detects when you stop            Sarvam       Groq          Sarvam
              (1.5 s of silence)               saaras:v4    gpt-oss-120b  bulbul:v3
                                               codemix      (20b backup)  (browser voice backup)
                                               (Groq Whisper backup)
end of round ─▶ /api/report (Groq, JSON) + speech stats counted in code ─▶ report page
```

- **Turn-taking.** The voice detector runs in the browser. If you pause mid-answer and keep talking, the parts are joined and any reply already being written is dropped. Talking while Meera speaks interrupts her (you can switch this off if she hears herself through speakers).
- **The interview plan is in code, not in the prompt.** `lib/interview.js` holds the topics. The model only writes the words and starts each reply with a tag (`[NEXT]`, `[FOLLOWUP]`, `[REPEAT]`, `[END]`). The code decides what happens next, with at most one follow-up per topic and a hard stop at 18 turns.
- **Everything has a free fallback.** Sarvam (₹100 free credit) handles Hinglish best. When it is missing or out of credit, transcription falls back to Groq Whisper and the voice to the browser's own.
- **No storage.** Nothing is saved on the server. The report and a session log (per-turn latency, provider used, interruptions) can be downloaded from the report page.

## Where to look

| File | What it is |
|---|---|
| `lib/interview.js` | Interviewer persona, topic plan, per-turn instruction, tag parsing, report prompt, input checks |
| `lib/llm.js` | Groq call with model fallback |
| `api/stt.js`, `api/tts.js`, `api/chat.js`, `api/report.js` | The four serverless functions |
| `public/app.js` | Conversation loop: voice detection, joining paused answers, interrupting, playback, report |
| `public/metrics.js` | Pace, Hindi share and filler words, counted in code |
| `test.js` | Self-checks for the tag parsing, input checks, report cleaning and speech stats |

## Run it

```
cp .env.example .env      # add SARVAM_API_KEY (optional) and GROQ_API_KEY
npm test
npm run dev               # http://localhost:3000, use Chrome or Edge
```

Deploys to Vercel as is (static `public/` plus `api/` functions). Set the same two variables in the Vercel project.

## Known limits

- Groq's free tier allows 10 requests a minute on gpt-oss-120b for the whole key, so a few people talking at the same time push turns to the smaller model.
- About 2.5 s from the end of your answer to Meera's voice: 1.5 s of silence to decide you are done, then transcription, reply and voice one after another. Streaming each step would cut this.
- With interrupting on and no headphones, echo can make Meera cut herself off.
- There is no rate limit per visitor yet; a public link can use up the free credit.
