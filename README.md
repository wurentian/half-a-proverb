# Half a Proverb

A party game for 3 to 12 players. Everyone sees the first half of a saying from somewhere in the world, invents a second half, then tries to pick the real ending out of the fakes.

- **2 points** for picking the real ending
- **1 point** for every player who picks yours
- The host ends the game whenever the table has had enough

Players need no account and no app: they open the link and type a 4-letter room code.

## Three ways to play

| | Online | Hybrid | Offline |
|---|---|---|---|
| Devices | everyone | everyone | host only |
| Host plays? | yes | yes (reads and plays) | no (reads) |
| Endings | typed on own device | typed on own device | written on paper |
| Who sees the mixed list | everyone | host only, reads it aloud | host reads paper + the real ending |
| Voting | tap on own device | out loud; host records each pick | out loud; host records |

In Hybrid the host's screen lists the endings **without marking the real one**, so the host can read them out and still vote fairly.

Details: an ending identical to the real one earns its author 2 points and they sit that vote out; identical fakes are merged and every author scores from its votes; nobody can vote for their own ending. A player who reloads or drops out comes back to the same seat. The host can skip a saying, carry on without a slow player, or remove a player.

## One-time setup (about 10 minutes)

Offline mode works with no setup. Online and Hybrid need a free Firebase project to pass messages between devices.

### 1. Firebase

1. Go to <https://console.firebase.google.com>, **Add project**, name it (for example `half-a-proverb`). Google Analytics can be off.
2. **Build → Authentication → Get started → Sign-in method → Anonymous → Enable → Save.**
3. **Build → Realtime Database → Create database.** Pick the location nearest you and **Start in locked mode**.
4. On the database's **Rules** tab, replace everything with the contents of [`database.rules.json`](database.rules.json) and press **Publish**.
5. **Project settings (gear icon) → General → Your apps → Web (`</>`).** Give it any nickname, leave "Firebase Hosting" unticked, **Register app**.
6. Copy the `firebaseConfig` object it shows into [`firebase-config.js`](firebase-config.js), in place of `null`:

   ```js
   export default {
     apiKey: "...",
     authDomain: "...",
     databaseURL: "...",   // must be present; if missing, reopen Project settings after step 3
     projectId: "...",
     appId: "..."
   };
   ```

These values are not secret. They only identify the project; what anyone can read or write is decided by the rules from step 4.

### 2. GitHub Pages

1. Repo **Settings → General → Danger Zone → Change visibility → Public** (Pages on a private repo needs a paid plan).
2. Repo **Settings → Pages → Build and deployment → Deploy from a branch → `main` / `(root)` → Save.**
3. After a minute the game is live at `https://<your-user>.github.io/half-a-proverb/`.

### Check it works

Open the site on two phones and a computer. On one, **Host a game → Online → Create room**. On the others, **Join a game**, type the code. Start, answer, vote: scores should appear on all three.

## The sayings

`quotes.json` holds 484 sayings, each split into a first and second half. It is built from `tools/quotes-source.txt`, one saying per line:

```
Origin | first half | second half | optional note shown at the reveal
```

Lines starting with `#` are left out of the deck (too short to split, or repeats), with the reason. To add, remove or re-split sayings, edit that file and run `node tools/build-quotes.mjs`.

## How it works

- Plain HTML, CSS and JavaScript, no build step. `game.js` is the screens, `logic.js` the rules, `sync.js` the Firebase connection.
- The host's device is the referee. It draws the saying, mixes the endings, counts votes and writes scores. If the host reloads, the game carries on.
- Each room lives under `rooms/<CODE>` in the Realtime Database. The rules let players read the public game state and write only their own seat, ending and vote; the real ending and the list of who wrote what are readable by the host alone until the reveal.
- The site is public, so the full list of sayings can be looked up by a determined player. It is a party game, not a tamper-proof one.
- Finished rooms are not deleted automatically. They are tiny; clear `rooms` in the Firebase console now and then if you like.

## Tests

```
npm install
npm test               # rules + five-tab play-through against an in-browser stand-in
npm run test:rules     # database security rules, in the Firebase emulator (needs Java)
npm run test:firebase  # one round through the real Firebase SDK against the emulators
```

Adding `?mock=1` to the URL runs the game against the in-browser stand-in (all tabs of one browser share a pretend database), which is handy for trying changes without Firebase.
