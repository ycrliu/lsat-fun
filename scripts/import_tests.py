#!/usr/bin/env python3
"""Build web/data/questions.json from scraped LawHub PrepTest JSON files.

    python3 scripts/import_tests.py ~/Downloads/scraped_tests

Keeps only Logical Reasoning sections, and tags every question with a question
type (from the stem) and a set of "signals" (from the stimulus). Both are plain
regex rules, so the tagging is deterministic and you can tune it here and
re-run. The app matches saved patterns against these tags.
"""
import glob
import json
import os
import re
import sys
from collections import Counter, defaultdict

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, "web", "data", "questions.json")

# Question types, in the order the app lists them.
QTYPES = [
    ("na", "Necessary Assumption"),
    ("sa", "Sufficient Assumption"),
    ("strengthen", "Strengthen"),
    ("weaken", "Weaken"),
    ("flaw", "Flaw"),
    ("resolve", "Resolve / Explain"),
    ("evaluate", "Evaluate"),
    ("principle_justify", "Principle (Justify)"),
    ("principle_apply", "Principle (Apply / Conform)"),
    ("mbt", "Must Be True"),
    ("mss", "Most Strongly Supported"),
    ("cannot", "Must Be False / Cannot Be True"),
    ("complete", "Complete the Argument"),
    ("main", "Main Conclusion"),
    ("role", "Argument Part / Role"),
    ("method", "Method of Reasoning"),
    ("parallel", "Parallel Reasoning"),
    ("parallel_flaw", "Parallel Flaw"),
    ("disagree", "Point at Issue / Agree"),
    ("other", "Other"),
]

SIMILAR = r"(similar|parallel|resembl|analogous|same (kind|pattern|form)|logical (features|structure))"

# First rule that matches wins, so the more specific rules come first.
STEM_RULES = [
    ("parallel_flaw", rf"(flaw|questionable|erroneous|faulty|unsound|mistaken|dubious|illogical).*{SIMILAR}|{SIMILAR}.*(flaw|questionable|erroneous|faulty|unsound|mistaken)|by parallel reasoning"),
    ("parallel", rf"{SIMILAR}.*(reasoning|argument|structure|pattern|above)|(reasoning|argument|pattern).*{SIMILAR}"),
    ("disagree", r"disagree|point at issue|at issue between|issue in dispute|in dispute between|agree (with each other )?(about|on|that|over)|committed to (dis)?agree|would (both )?agree"),
    ("flaw", r"\bflaw|vulnerable to|questionable (because|in that|on the grounds)|an error in|error (of|in) (the )?reasoning|reasoning error|questionable aspect"),
    ("principle_justify", r"principles?\b.*(justif|support|underl|basis)|(justif|support).*\bprinciples?\b.*\?|principle.*if (valid|established|accepted)|generalizations?, if (valid|true).*justif"),
    ("principle_apply", r"conforms?|principles?|proposition|generalization|illustrat|policy (stated|described)|exemplif|violat|in accordance with"),
    ("sa", r"(follows logically|properly (drawn|inferred)|logically follows?|can be properly (drawn|inferred)|conclusion.*valid(ly)?) (from the premises )?if|if (which one of the following is )?assumed|if assumed|assum.*(allows|enables|would allow|would enable|permits)|properly drawn if|justif(y|ies) the conclusion.*assum"),
    ("na", r"assumption|assum(es|ed|ing)\b|presuppos|depends on|relies on|takes for granted.*\?$"),
    ("evaluate", r"(most|more) (useful|helpful|relevant|important).*(know|evaluat|determin|assess|answer|establish)|contribute most to an evaluation|evaluat(e|ing).*(argument|claim|hypothes|reasoning|conclusion)|relevant to (evaluating|assessing)"),
    ("resolve", r"resolve|resolution|reconcil|paradox|discrepancy|puzzl|apparent(ly)? (conflict|contradict|inconsisten)|account for|(?<!the )(?<!'s )(?<!s' )expla(in|ining)\b|(to|an|constitute an) explanation of"),
    ("role", r"\broles?\b|figures in|function of|functions? (in|primarily|as)|serves? (to|as|in)|is used (to|in|as|by)|is offered|plays? (in|which)|(describes|characterizes) the (relationship|role|function)|logical relation"),
    ("method", r"proceeds by|method of|method .* uses|strategy|response (to|is)|seeks to do|^in (her|his|their) argument,|technique|argumentative strateg|strateg(y|ies) of argument|responds? to.* by\b|(does|uses|employs) which one|by doing which|counters?.* by\b|challeng.* by\b|argument does which|reasoning is (carried out|structured)|how the argument|argues by|in (responding|replying) to|attempts to (refute|counter)|respon(se|ds).*(is structured|proceeds|uses|which one)|describes? (the )?(way|how)|describes.*(argument|reasoning)( as a whole)?\??$"),
    ("flaw", r"flaw|vulnerable|weakness|questionable|error|criticism|criticiz|fallac|fails to|reasoning.* weak|logical(ly)? (problem|defect)|unwarranted|mislead|not (well )?support|is not sound|suspect|mistake|inadequa"),
    ("weaken", r"weaken|undermine|limits the effectiveness|indicates that .* (ineffective|mistaken|wrong)|cast(s)? (the most |serious |some )?doubt|call(s)? (into|in) question|counter(s|example)?\b|damag|argue(s)? against|evidence against|challenge|objection|refut|least support|jeopardiz|threat|detract|argument against|doubtful|speak(s)? against|undercut|tends? to (disconfirm|invalidate)|invalidat|strongest (reason|grounds).*(reject|against|not)"),
    ("strengthen", r"strengthen|(most|strong|strongest|additional|further|more|best|adds?|provides?|lends?|gives?|greatest) (\w+ )?(support|justification|evidence|grounds|reason|basis)s? for|supports? the (argument|claim|conclusion|hypothes|position|view|reasoning|prediction|contention|explanation|inference)|support(s)?.*(argument|hypothesis|conclusion|claim|position|explanation|contention|view|opinion|prediction|theory|reasoning)|justif|bolster|confirm|defen[ds]|shore up|strongest reason|logical(ly)? (basis|ground)"),
    ("main", r"main (point|conclusion|idea)|conclusion (drawn|of the|in the|that)|overall conclusion|expresses the (conclusion|point)|states the (conclusion|point)|(argument|passage|reasoning).*conclu(des|sion)|conclusion.*(argument|above)|point (of|made|that)|is (structured|designed|intended) to (lead|establish|show)|arguing (that|for)|argues that$|argument is directed toward"),
    ("cannot", r"cannot be true|must (also )?be false|could be true except|can be true except|inconsistent with|conflicts? with|contradict|cannot (also )?be|impossible|violat|could not be true|logically incompatible|not be true|must be false"),
    ("complete", r"completes?|completion"),
    ("mbt", r"must (also |then )?be true|properly (be )?(inferred|concluded|drawn)|follows? logically|logically follows?|can be (correctly |validly |logically |reasonably )?(inferred|concluded|deduced)|(logical|valid|proper) (inference|conclusion|consequence)|logically (inferred|implied|concluded)|be inferred|infer(red|ence)?\b|implies|could be true|can be true|(is|are) (also )?true|must (also )?(be|have)|logically committed|implication|implied|entail|conclu(de|sion)|interpreted"),
    ("mss", r"support|suggest|illustrat|reasonabl|likel|expect|example|consistent"),
]
STEM_RULES = [(k, re.compile(p, re.I)) for k, p in STEM_RULES]


def classify_stem(stem, stimulus=""):
    s = re.sub(r"\s+", " ", stem).strip()
    low = s.lower()
    # "X is most strongly supported by the statements above" → the stimulus is
    # the support, so this is an inference question, not Strengthen.
    if re.search(r"(supported|support(s)? for|support) (by|from) (the|which)", low) and not re.search(r"\bEXCEPT\b|if true", s):
        if re.search(r"(statements|information|passage|claims|above|evidence|facts|data|considerations)", low) and not re.search(r"principle|disagree|agree|criticism|flaw", low):
            return "mss"
    if re.search(r"(above|statements|information|passage|claims|findings|results|evidence|facts|data|observations)[^?]*(most strongly supports?|provides? the most support for|most support|best supports?|supports?) (which|the (view|claim|conclusion|hypothesis|inference|contention) that)", low) and not re.search(r"disagree|agree about", low):
        return "mss"
    if re.search(r"completes? the (argument|passage|paragraph|reasoning|explanation|last sentence|statement|sentence)", low):
        if re.search(r"properly drawn|follows logically|logically follows", low) and re.search(r"if which|if assumed", low):
            return "sa"
        return "complete"
    for key, rx in STEM_RULES:
        if key in ("method", "role") and "if true" in low:
            continue
        if rx.search(s):
            return key
    return "other"


# Signals: features of the stimulus that patterns can be keyed on.
SIGNALS = [
    ("conditional", "Conditional logic", r"\b(if|unless|only if|only when|whenever|without|requires?|required|necessary|must|cannot|any(one|thing)?|every(one|thing)?|all|no one|none|never|always|until|except)\b"),
    ("quantifier", "Most / some", r"\b(most|some|many|majority|minority|few|several|usually|often|generally|typically|tends? to|nearly all|almost (all|every)|rarely|sometimes)\b"),
    ("causal", "Causal claim", r"\b(caus\w+|because of|due to|leads? to|led to|results? (in|from)|resulted|produc(es|ed|ing)|responsible for|effects?|affects?|contribut\w+|prevents?|promot\w+|induc\w+|triggers?|explain(s|ed)? (by|why)|as a result|consequence|thereby|reduc(es|ed|ing) the (risk|likelihood|incidence)|helps? (to )?(prevent|reduce|protect))\b"),
    ("correlation", "Correlation", r"\b(correlat\w+|associated with|linked (to|with)|more likely|less likely|tend(s|ed)? to (be|have)|higher (rates?|incidence|levels?|risk)|lower (rates?|incidence|levels?|risk)|coincid\w+|whenever|accompan\w+|at the same time|the more .* the (more|less|greater))\b"),
    ("statistics", "Numbers / percentages", r"(\bpercent(age)?s?\b|%|\bproportions?\b|\brates?\b|\baverage\b|\bnumbers? of\b|\bratio\b|\bper capita\b|\btwice\b|\bhalf\b|\bdoubl\w+|\bfraction\b|\bone-(third|fourth|half)\b|\bmedian\b|\btotal\b|\bprobab\w+)"),
    ("sample", "Study / survey / sample", r"\b(surveys?|stud(y|ies)|polls?|sampl\w+|respondents|experiments?|researchers? (found|compared|studied|tested|observed)|subjects|participants|volunteers|control group|placebo|questionnaires?|trial)\b"),
    ("comparison", "Comparison", r"\b(more|less|fewer|greater|higher|lower|better|worse|larger|smaller|faster|slower)\b[^.]{0,60}\bthan\b|\bcompared (to|with)\b|\bin contrast\b|\bwhereas\b"),
    ("analogy", "Analogy", r"\b(just as|similarly|likewise|analog\w+|is like|are like|akin to|comparable to|in the same way|by the same token|no different from)\b"),
    ("belief", "Belief / opinion vs fact", r"\b(belie(f|ve|ves|ved)|thinks?|thought|opinion|claims? that|claimed|assert\w*|maintains?|argues? that|contend\w*|perceiv\w+|feels?|consider(s|ed)?|according to|critics|proponents|opponents|it is (widely|commonly|generally) (held|believed|thought|assumed))\b"),
    ("normative", "Should / ought", r"\b(should|ought|obligat\w+|moral(ly)?|ethical(ly)?|right to|wrong to|justified|unjust\w*|permissible|duty|deserv\w+|fair|unfair)\b"),
    ("temporal", "Change over time", r"\b(increas\w+|decreas\w+|declin\w+|rose|risen|fell|fallen|grew|grown|dropped|since \d{4}|years? ago|over the (past|last)|in recent years|used to|no longer|formerly|previously|before|after)\b"),
    ("prediction", "Prediction / plan", r"\b(will|would|going to|plan(s|ned)?|propos\w+|likely to|unlikely to|in order to|so that|goal|aims?|intend\w*|polic(y|ies)|strategy)\b"),
    ("evidence_absence", "Lack of evidence", r"\b(no evidence|not been (shown|proven|proved|established|demonstrated)|never been (shown|proven|proved)|unproven|no (proof|reason to (think|believe|suppose))|has yet to|failed to (show|prove|find|establish)|there is no (proof|evidence))\b"),
    ("dialogue", "Two speakers", None),
]
SIGNAL_RX = [(k, re.compile(p, re.I)) for k, _, p in SIGNALS if p]
SPEAKER_RX = re.compile(r"(?:^|\n\n)\s*([A-Z][\w.'’-]*(?: [A-Za-z.'’-]+){0,3}):")


def detect_signals(stimulus):
    out = [k for k, rx in SIGNAL_RX if rx.search(stimulus)]
    speakers = {m.group(1) for m in SPEAKER_RX.finditer(stimulus)}
    if len(speakers) >= 2:
        out.append("dialogue")
    return out


def clean_stimulus(raw):
    s = raw.replace("\r", "")
    s = re.sub(r"^\s*Question Prompt Passage\s*", "", s)
    paras = [re.sub(r"\s+", " ", p).strip() for p in re.split(r"\n\s*\n", s)]
    paras = [p for p in paras if p]
    merged = []
    for p in paras:
        prev = merged[-1] if merged else None
        # Scrape artifacts: a speaker label split from its text ("Dr. Z:" / text),
        # or a paragraph broken mid-sentence.
        if prev is not None and (
            (prev.endswith(":") and len(prev) < 60)
            or (not re.search(r"[.?!:\"”'’)_]$", prev) and re.match(r"[a-z]", p))
        ):
            merged[-1] = prev + " " + p
        else:
            merged.append(p)
    return "\n\n".join(merged)


def main():
    src = os.path.expanduser(sys.argv[1]) if len(sys.argv) > 1 else os.path.expanduser("~/Downloads/scraped_tests")
    files = sorted(glob.glob(os.path.join(src, "*.json")))
    if not files:
        sys.exit(f"No .json files found in {src}")

    questions, skipped = [], 0
    for path in files:
        m = re.search(r"(\d+)", os.path.basename(path))
        pt = int(m.group(1)) if m else os.path.basename(path)
        with open(path, encoding="utf-8") as fh:
            raw = json.load(fh)
        by_section = defaultdict(list)
        for q in raw:
            by_section[q.get("section")].append(q)
        for sec in sorted(by_section):
            qs = by_section[sec]
            # Reading Comp sections carry the whole passage as the "stimulus".
            if sum(len(q.get("stimulus") or "") for q in qs) / len(qs) > 1500:
                continue
            for q in qs:
                choices = q.get("choices") or []
                letters = [c.get("letter") for c in choices]
                if letters != list("ABCDE") or q.get("correctLetter") not in letters or not (q.get("stem") or "").strip():
                    skipped += 1
                    continue
                stim = clean_stimulus(q.get("stimulus") or "")
                stem = re.sub(r"\s+", " ", q["stem"]).strip()
                selected = next((c["letter"] for c in choices if "SELECTED" in (c.get("status") or "")), None)
                questions.append({
                    "id": f"PT{pt}-S{sec}-Q{q['q_num']}",
                    "pt": pt,
                    "section": sec,
                    "num": q["q_num"],
                    "stimulus": stim,
                    "stem": stem,
                    "choices": [
                        {"letter": c["letter"], "text": re.sub(r"\s+", " ", c.get("text") or "").strip(),
                         **({"rationale": c["rationale"].strip()} if (c.get("rationale") or "").strip() else {})}
                        for c in choices
                    ],
                    "answer": q["correctLetter"],
                    "type": classify_stem(stem, stim),
                    "except": bool(re.search(r"\bEXCEPT\b|\bLEAST\b", stem)),
                    "signals": detect_signals(stim),
                    # Your history from LawHub at the time of the scrape.
                    "lawhub": {"result": q.get("result"), "selected": selected, "flagged": bool(q.get("flagged"))},
                })

    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    payload = {
        "qtypes": [{"key": k, "label": v} for k, v in QTYPES],
        "signals": [{"key": k, "label": v} for k, v, _ in SIGNALS],
        "questions": questions,
    }
    with open(OUT, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, ensure_ascii=False, separators=(",", ":"))

    labels = dict(QTYPES)
    counts = Counter(q["type"] for q in questions)
    print(f"Wrote {len(questions)} LR questions from {len(files)} tests to {OUT} ({skipped} skipped)")
    for k, _ in QTYPES:
        if counts[k]:
            print(f"  {counts[k]:5d}  {labels[k]}")
    if "--debug" in sys.argv:
        want = sys.argv[sys.argv.index("--debug") + 1] if len(sys.argv) > sys.argv.index("--debug") + 1 else "other"
        seen = Counter(q["stem"] for q in questions if q["type"] == want)
        for stem, n in seen.most_common(400):
            print(f"    {n:3d} {stem}")


if __name__ == "__main__":
    main()
