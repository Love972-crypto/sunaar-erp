# Sunaar — "Add a Customer Reference" training video

A short, narrated training video (Indian-English voice-over) that shows an RSO
how to log a customer reference: **Login → CRM → Customer References → Add
Reference → fill → Save**.

It is built from **real screenshots** of the live app (driven with Playwright)
and assembled with **Remotion**. Nothing here touches the app itself.

```
capture.mjs      Playwright → drives the real flow, saves 4K PNGs to assets/raw/
scenes.json      the storyboard: per-scene asset, caption, step, focus point, narration
tts.ps1          Windows OneCore/WinRT → one voice-over WAV per scene → public/audio/
                 (voice = Microsoft Ravi en-IN; SAPI David fallback)
durations.mjs    reads each WAV's length → durations.json (times each scene)
src/             Remotion composition (logo intro/outro, Ken-Burns + highlight
                 ring + cursor + step badge + captions)
out/             rendered output (sunaar-add-reference.mp4)
```

## Rebuild from scratch

Prereqs: Node 18+, Google Chrome installed. From this folder:

```powershell
npm install

# 1. Capture the real flow (needs the dev server running against the live API —
#    set web/.env.local VITE_PROXY_TARGET=https://erpmobile.anvatrix.cloud, then
#    `npm run dev` in ../../web). Logs in as the RSO and saves a TEST reference.
npm run capture

# 2. Stage shots + generate the voice-over + time the scenes
Copy-Item assets\raw\*.png public\shots\ -Force
npm run tts
npm run durations

# 3. Render the MP4 (1920x1080, H.264 + AAC)
npm run render        # -> out/sunaar-add-reference.mp4
```

Preview/iterate interactively with `npm run studio`.

## Customising

- **Wording / captions / steps** → edit `scenes.json` (then re-run `tts` +
  `durations` + `render`).
- **Voice** → `tts.ps1` `-VoiceName` uses Windows OneCore/WinRT voices. Default
  is `Microsoft Ravi` (Indian-English, male). To switch to the female
  Indian-English voice: `npm run tts -- -VoiceName "Microsoft Heera"` (then
  re-run `durations` + `render`). `-Rate` controls speed (0.9 = a touch slower
  for clarity). If a OneCore voice is missing it falls back to SAPI
  `Microsoft David Desktop`. A Heera preview is in `out/voice-sample-heera.wav`.
- **Highlight position** → each scene's `focus: {x, y}` is a 0–1 fraction of the
  frame. `action` is `click` (cursor + ripple), `type`, or `highlight` (ring only).

## The test row

`capture.mjs` saves ONE clearly-marked test reference on the live database
(referrer **Training Demo**, customer **Test Customer (training)**, mobile
**9812345670**, RSO 182 Nimra, branch MMK). To remove it:

```sql
DELETE FROM customer_reference.referrals
 WHERE referred_mobile = '9812345670'
   AND rso_emp_code = 182
   AND referred_name = 'Test Customer (training)';
```
