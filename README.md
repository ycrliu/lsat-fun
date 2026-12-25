# LR Pattern Trainer

Practice LSAT Logical Reasoning questions against your own library of patterns.
No LLM and no backend: a static page, a question file, and rules.

- **Practice** — answer a question cold, or press `H` to climb the hint ladder:
  question type first, then your matching patterns one at a time (the cue first,
  the method only when you ask for it).
- **After answering** — mark which pattern applied (the question becomes a worked
  example of it, with your note), or press `P` to save a new pattern from the
  question.
- **Patterns** — your library. Each pattern says which question types it applies
  to, which stimulus signals (causal, conditional, statistics, …) and trigger
  words it keys on. That is all the app uses to decide what to show.
- **Progress** — accuracy by question type and by pattern, your LawHub history,
  and one-click drills of what you missed.

## Run it

```bash
python3 scripts/import_tests.py ~/Downloads/scraped_tests   # builds web/data/questions.json
python3 -m http.server 8377 --directory web                  # http://127.0.0.1:8377
```

## Deploy

```bash
vercel deploy --prod
```

`web/data/` is git-ignored (it holds the imported questions) but is uploaded by
the Vercel CLI, so deploy from a machine that has run the import. A GitHub-triggered
Vercel build would have no questions.

## Your data

Patterns, attempts and notes live in the browser's local storage, per browser and
per site address. Use **Progress → Export backup** to save a JSON file and
**Import backup** to restore it or move to another device. `web/seed-patterns.json`
is only the starting set for a browser that has no patterns yet.

## How matching works

`scripts/import_tests.py` tags each question with a type (regex rules on the
stem) and signals (regex rules on the stimulus). A pattern is offered on a
question when the type fits and, for patterns with no type, at least one signal
or trigger word hits; linked examples, signal hits and trigger-word hits rank it
higher. Wrong type on a question? Fix it in the review panel — the correction is
saved with your data. To change the rules themselves, edit `STEM_RULES` /
`SIGNALS` and re-run the import.
