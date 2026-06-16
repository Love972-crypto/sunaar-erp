# Sunaar — Celebrations training video (energetic + gem mascot)

An upbeat birthday/anniversary training video for RSOs: how to **clear the
backlog (June 1 → yesterday)**, wish + **Celebrate with a photo**, and how that
**counts toward your score** (5/month = 7 points). Stars an original animated
**gem mascot** ("Twinkle"), confetti, an upbeat music bed and a peppy
Indian-English voice (**Microsoft Heera**).

Built from **real screenshots** of the live app (Playwright) + **Remotion**.
Kept separate from `../training-video/` on purpose. Nothing touches the app.

```
capture-celeb.mjs   Playwright → real flow + 1 TEST celebration (photo upload) → public/celeb/shots/
measure-celeb.mjs   prints exact element centres for accurate highlights
scenes.json         storyboard: per-scene asset/caption/focus/mascot/confetti/narration
music.mjs           synthesizes the upbeat loop → public/celeb/music.wav
tts.ps1             OneCore voice (Heera, en-IN, peppy rate) → public/celeb/audio/
durations.mjs       WAV lengths → durations.json
src/                Remotion: Mascot, Confetti, HypeScene, ShotScene, ScoringScene
out/                sunaar-celebrations.mp4
```

## Rebuild

```powershell
npm install
# dev server vs live API must be up (web/.env.local VITE_PROXY_TARGET=https://erpmobile.anvatrix.cloud ; npm run dev)
npm run capture          # real flow + 1 test celebration on live
npm run tts              # peppy Heera voice-over
npm run music            # upbeat loop
npm run durations
npm run render           # -> out/sunaar-celebrations.mp4
```

`npm run studio` to preview/iterate. Voice: `tts.ps1 -VoiceName "Microsoft Ravi"`
(male) or `-Rate 1.0` (calmer). Mascot poses: idle / point / cheer / wave.

## The test celebration

`capture-celeb.mjs` marks ONE real row celebrated with a sample festive photo:
**SHADI RAM** (cust 24726, branch MMK, birthday 06-Jun-2026). To undo:

```sql
DELETE FROM crm.celebrations
 WHERE cust_id = '24726' AND celebration_date = '2026-06-06';
-- (resets the test celebration; the customer + their date are untouched)
```
