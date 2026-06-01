# cue-vox js — Demo Walkthrough

A canonical 10-question walkthrough for showing the chassis to someone. Paste
each question into the chat in order and narrate the benefit. Everything here
maps to real tools, skills, the actual substrate (projects like **Deep Work**
and **Garden Rebuild**), and the three pinned modifiers — nothing is invented.

**Quick start:** type **demo** in the chat and it prints these questions (from
`data/demo.json`) so you can paste them one at a time. No narration, just the
deck.

**Fresh-page defaults** (assume this is the starting point): custom instructions
**blank**, pirate **off**, Concise Replies **on**. So every answer in steps 1–7
is already terse — that *is* the Concise pin working, which we reveal in step 9.

**Setup:** open the **Monitor** panel (📊 in the Do menu) and keep it beside the
chat. It shows the route, the source (tool / model / DB-cache), and the
crystallization happening live as you paste. That panel *is* the "show the
operation" surface.

The ten build as an arc: **routing → memory → governance → pinned modifiers.**

---

## A. Routing to live data (the chassis)

**1. "What's heating up right now?"**
Natural language gets routed to a tool (whats_hot) and answered from the real
substrate, not model guesswork. Point at the Monitor: source = tool.

**2. "How's the Garden Rebuild going?"**
A parameterized tool call — it extracts "Garden Rebuild" and pulls that one
project's status (status_on). The model fills the argument; the data stays real.

## B. The dual-runtime memory (the differentiator)

**3. "What is entropy?"**
No tool matches, so the model answers — and the turn crystallizes into the
cache. Watch the Monitor write a new DB record.

**4. "Is it reversible?"**
Continuity. "it" resolves to *entropy* from the previous turn (coreference), so
it answers in context instead of asking what you mean.

**5. "What's entropy, simply?"**
A DB cache hit — the same canonical question, served instantly from the
crystallized record. Monitor source = db (cache). This is the write-once,
serve-cheap payoff.

**6. "What have I asked you about so far?"**
The recall skill — semantic memory over everything cached this session. This is
the one move only this architecture can make: it remembers the conversation as
queryable substrate.

## C. Governance

**7. "What are your policies?"**
The policy skill — the system cites the governance layers it runs under
(dumb-by-design, source-fidelity, cost-governor…). A trust surface, not a black
box.

## D. Pinned modifiers (persistent, heat-weighted — set the pin, then re-paste)

**8. Drag the pirate slider up, then paste: "What's heating up right now?"**
The pinned slider modulates every reply live. Same question as #1, now in pirate
voice — and the higher the slider, the stronger. The pin is persistent context,
weighted by heat.

**9. Toggle Concise Replies OFF, then paste: "What should I focus on next?"**
It's on by default, so every answer so far has been tight — turn it off and the
same kind of question opens up. The pin controls verbosity; the audience has
been feeling it work the whole time without knowing.

**10. Pin a custom instruction (e.g. "end every answer with a one-line
takeaway"), then paste: "How's Deep Work doing?"**
Free-form pinned instructions ride along on every turn — your directive is
applied without restating it. Pins stack: pirate + concise + custom all compose.

---

**The throughline to narrate:** questions 1–2 prove it's wired to real data,
3–6 prove it remembers, 7 proves it's accountable, and 8–10 prove you can steer
its voice persistently — all running locally in the browser, no server.
