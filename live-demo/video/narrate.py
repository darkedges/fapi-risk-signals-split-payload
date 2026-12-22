"""Speaks each cue of script.json with Kokoro-82M, one WAV per cue, loading the model once. A cue whose words haven't changed is kept."""
import hashlib, json, pathlib, sys, warnings

import numpy, soundfile, spacy, torch
from kokoro import KPipeline
from spacy.language import Language

# Kokoro's dictionary asks what part of speech a word is, for the few that are said two ways, and spaCy's model for that is a download.
# This script has so few such words that naming them does instead. `--say` prints how each cue will be pronounced.
PUNCTUATION = {".": ".", "?": ".", "!": ".", ",": ",", ":": ":", ";": ":"}
KINDS = {"the": "DT", "a": "DT", "an": "DT", "i": "PRP", "'s": "POS", "to": "TO", "in": "IN", "by": "IN", "on": "IN", "for": "IN", "use": "VBP", "is": "VBZ", "that": "DT"}


@Language.component("kinds")
def kinds(doc):
    for token in doc:
        token.tag_ = PUNCTUATION.get(token.text) or KINDS.get(token.lower_, "NN")
    return doc


def tokenizer(*_, **__):
    nlp = spacy.blank("en")
    nlp.add_pipe("kinds")
    return nlp


spacy.util.is_package = lambda _: True
spacy.load = tokenizer

warnings.filterwarnings("ignore")
script = json.loads(pathlib.Path(sys.argv[1]).read_text(encoding="utf-8"))
out = pathlib.Path(sys.argv[2])
out.mkdir(parents=True, exist_ok=True)
pipeline = None
if "--say" in sys.argv:
    quiet = KPipeline(lang_code=script["language"], repo_id="hexgrad/Kokoro-82M", model=False)
    for cue in script["cues"]:
        _, tokens = quiet.g2p(cue["text"])
        print(cue["id"], " ".join(f"{t.text}/{t.phonemes}" for t in tokens))
        doubts = {t.text: quiet.g2p.lexicon.golds.get(t.text.lower()) for t in tokens if isinstance(quiet.g2p.lexicon.golds.get(t.text.lower()), dict)}
        if doubts: print("   said two ways:", doubts)
    sys.exit()
for cue in script["cues"]:
    wav, note = out / f"{cue['id']}.wav", out / f"{cue['id']}.sha"
    key = hashlib.sha256(json.dumps([cue["text"], script["voice"], script["speed"]]).encode()).hexdigest()
    if wav.exists() and note.exists() and note.read_text() == key:
        continue
    pipeline = pipeline or KPipeline(lang_code=script["language"], repo_id="hexgrad/Kokoro-82M")
    with torch.inference_mode():
        audio = numpy.concatenate([numpy.asarray(a, dtype=numpy.float32).reshape(-1) for _, _, a in pipeline(cue["text"], voice=script["voice"], speed=script["speed"])])
    loud = numpy.flatnonzero(numpy.abs(audio) > 0.01)  # Kokoro pads each cue with silence, which would add to the gaps
    audio = audio[max(0, loud[0] - 1200):loud[-1] + 2400]
    soundfile.write(wav, audio, 24000, subtype="PCM_16")
    note.write_text(key)
    print(f"{cue['id']}: {len(audio) / 24000:.1f}s", flush=True)
