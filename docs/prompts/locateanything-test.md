Goal: find out if LocateAnything-3B (https://huggingface.co/nvidia/LocateAnything-3B) can find the disc and the field's cones or corners in our drone film, so we know if this kind of model is worth pursuing. Its license is for research or evaluation only, so we can't ship it.

Use https://github.com/IvanYau88/film-room, branch `dev`, on this PC. Read `CLAUDE.md`, "Disc tracking" in `tracker/README.md` and "Field mapping" in `README.md` first. Start after the ARC-SORT test is finished, because they share the graphics card.

First, get it running on 10 practice frames that won't be in the test. Try Windows, then WSL. Settle the exact question to ask it, and check whether it shrinks the picture. If it won't run, report the error, what you tried and the card memory used, then stop. That counts as finished.

Then pick 100 test frames, half from the 10-28 night practice and half from Texas BBQ vs Rawhide: 60 with the disc in the air, 20 with no disc, and 20 of the field with at least 4 cones or corners where possible. Ryan marks the answers before seeing any output.

It's finished when, split by film:
- a disc table shows found, missed and false finds for this model and today's disc finder, on the same 80 frames
- a field table shows the same for this model against Ryan's marks
- each job is called "promising" or "not promising"

A find counts within 13 pixels at 1080p.
Disc is promising only if it finds more than today's finder, with no more false finds, on both films.
Field is promising only if it gets at least 4 right and none wrong on at least half the frames that show 4 or more.

Limits:
- Keep the model, its code and its output in a separate folder, away from the app, our labels and training data, because of the license.
- Keep frames on this PC and out of the repo, because they're private.
- Don't change Film Room's code, settings or live site.

How you get there is up to you. Include the seconds per frame, card memory used, the exact question asked, and what you didn't check.
