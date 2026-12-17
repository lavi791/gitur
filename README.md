# gitur

Fretpath, a free guitar trainer that takes you from zero to master. It is a single
site that runs entirely in the browser: no server and nothing to pay for. Google sign-in
(optional) syncs progress through Firebase's free plan.

## Features

- **Welcome questions and profile**: on first visit it asks about your level, skills,
  styles, goals and practice time, sets your starting level and builds your plan from
  your answers. The profile page shows your stats and tempo progress.
- **Coach**: the camera watches your hands (MediaPipe hand tracking) and the microphone
  listens to your notes, giving live tips on finger arch, wrist angle, finger movement,
  strumming and timing. Video and audio stay on the device.
- **Ask AI**: a guitar-only helper. The free engine runs a small model on your device with
  WebLLM (needs WebGPU, best on a laptop). Optionally paste your own Anthropic API key to
  use Claude instead; the key is stored only in that browser.
- **Today**: a daily 15-minute practice plan (warm-up, chord changes, riff, fingerstyle
  piece) picked from your weakest and least recently played exercises, with block
  timers, a streak counter and a practice calendar.
- **Learn**: 36 lessons across six levels, from first chords to arranging your own
  fingerstyle pieces.
- **Tab**: drills, riffs and licks, and fingerstyle pieces learned part by part.
  Each plays along with a count-in, loop and cursor, and remembers your best clean tempo.
- **Songs**: a searchable library of traditional, public-domain songs, plus pasting any
  chord sheet (chords-over-lyrics or ChordPro) to transpose it and find the easiest capo.
- **Detect**: finds the major and minor chords and the likely key in an MP3 or WAV,
  analysed locally in the browser.
- **Convert**: turns a chord progression into fingerpicking tab or a strumming part,
  with style presets (pop percussive, folk Travis, ballad, rock to acoustic, blues
  shuffle, classical) and an automatic capo finder.
- **Chords** and **Practice**: playable chord diagrams, a metronome, tuning tones and a
  one-minute chord-change trainer.

Progress is stored in the browser's `localStorage`, so it stays on the device you use.

## Running it

Open `index.html` in a browser. No build step is needed.

To host it free on GitHub Pages, the repository must be public (Pages on private
repositories needs a paid GitHub plan). Then go to **Settings → Pages**, choose
**Deploy from a branch**, and pick `main` with the `/ (root)` folder.

## Turning on Google sign-in (Firebase, free)

Accounts use Firebase Authentication and Cloud Firestore on the free Spark plan.

1. Go to https://console.firebase.google.com, click **Create a project**, name it `gitur`,
   and turn Google Analytics off.
2. **Build → Authentication → Get started → Sign-in method → Google → Enable**, choose
   a support email, **Save**.
3. **Authentication → Settings → Authorized domains → Add domain**: `lavi791.github.io`.
4. **Build → Firestore Database → Create database**, pick a location, start in
   **production mode**. Then on the **Rules** tab replace the rules with:

   ```
   rules_version = '2';
   service cloud.firestore {
     match /databases/{database}/documents {
       match /users/{uid} {
         allow read, write: if request.auth != null && request.auth.uid == uid;
       }
     }
   }
   ```

   and click **Publish**.
5. **Project settings (gear) → General → Your apps → Web (`</>`)**, register an app
   named `gitur` (no hosting), and copy the `firebaseConfig` object.
6. Paste it into `index.html` in place of `const FIREBASE_CONFIG=null;`.

The web config is not a secret: the Firestore rules above are what keep each person's
data private to their own Google account.
