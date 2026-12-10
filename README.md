# ReChord on the web

[ReChord](https://github.com/dabestakoh/ReChord)'s player as a website that works in any browser (Chrome, Edge, Firefox, Safari on iPhone) without the ReChord browser extension. You host it for free on [Render](https://render.com).

## Put it online (once, about 15 minutes)

1. **GitHub:** make a new repository (public or private), then **Add file → Upload files** and drag in *everything in this folder*. Commit.
2. **Render:** sign up at [render.com](https://render.com) with your GitHub account. Choose **New → Blueprint**, pick the repository, then **Apply**. The free plan needs no card.
3. Wait for the first build (5–10 minutes; the **Logs** tab shows progress). Your site's address is at the top of the service page, like `https://rechord-abcd.onrender.com`.

**On iPhone:** open the address in Safari, then **Share → Add to Home Screen**. ReChord then opens full screen, like an app.

## Good to know

- **It sleeps when idle.** A free Render service sleeps after about 15 minutes with no visitors, and the next visit takes up to a minute to wake it.
- **Updating to a newer ReChord:** in Render, **Manual Deploy → Clear build cache & deploy**. Each build fetches the latest ReChord.
- **Anyone with the address can use it.** It isn't listed anywhere, but don't post the link publicly.
- **Listen Together** is off unless you set ReChord's server address as the environment variable `VITE_PARTY_SERVER_URL` in Render and redeploy.

## What works

| | |
|---|---|
| Browse, search, artist/album pages, queue | ✅ |
| YouTube Music playback | ✅ in desktop browsers. On iPhone it needs **iOS 17.1+** and may stop when the screen locks |
| Lyrics | ✅ |
| YouTube Music sign-in (library, playlists, history, multiple accounts and channels) | ✅ by pasting your sign-in cookies (below) |
| Spotify (playlists, liked songs, canvas videos) | ✅ by pasting your `sp_dc` cookie (below) |
| Discord status | ❌ Not in this version |
| ReChord's Android-only features (vinyl skins, USB DAC/Hi-Res, local library) | ❌ They aren't part of the web player |

**If pages say "Couldn't load" or songs won't play:** YouTube sometimes challenges requests from cloud servers. Try again later, or redeploy, which may give the service a different address. If it keeps happening, the same server can run on your own computer instead (below).

## Signing in to YouTube Music and Spotify

A website can't see your browser's sign-ins, so ReChord asks for them once. Click **Sign In** (YouTube Music), or **Connect** on the Spotify page, and a ReChord box explains what to copy:

- **YouTube Music:** your cookies from `music.youtube.com`. Copy them from a **private/incognito window** you signed in to, then close that window *without* signing out, so Google doesn't end the session. Pasting a cookies.txt file or a JSON cookie export works too.
- **Spotify:** the value of the `sp_dc` cookie on `open.spotify.com`.

Things to know:

- **The cookies stay in your browser.** They're never written to the server; each signed-in request sends them through your server to YouTube or Spotify, and to no other site.
- **They work like a password.** Anyone who gets them can use your account. Only paste them into your own ReChord site, and don't use it on a shared computer.
- **To remove them,** open the same box (Sign In, or Account → Add Account) and choose **Remove sign-in**. Signing out on YouTube/Spotify, or changing your password, also ends them.
- **Each browser signs in separately.** On iPhone, paste the same text there: send it to yourself from the computer, for example.
- **Google may end a session** it sees used from an unfamiliar server. If you're signed out after a while, paste fresh cookies.

## Run it on your own computer instead

You need [Node.js 22](https://nodejs.org) and [Git](https://git-scm.com). In a terminal, in this folder:

```
git clone --depth 1 https://github.com/dabestakoh/ReChord.git rechord
node overlay/prepare.mjs rechord
cd rechord/web
corepack enable
pnpm install
node hosted/scripts/build.mjs
node hosted/server/server.mjs
```

Then open http://localhost:10000. To use it from your phone on the same Wi-Fi, open `http://<your computer's IP>:10000`.

## How it works

ReChord's web player normally needs its browser extension to reach YouTube. Here, the site's own small server does that job:

- `hosted/src/boot.ts` runs before the player. It answers the player's extension calls in the page, using the extension's own code (`web/extension/lib`, plus `overlay/dispatch.ts`).
- `hosted/src/proxyFetch.ts` sends the requests the extension would have changed to the server, with the headers the extension's rules call for (`hosted/src/dnr.ts`). Everything else goes straight from the browser.
- `hosted/src/cookieJar.ts` and `connectDialog.ts` hold the sign-ins you paste and stand in for the browser's cookie jar, which the extension's code reads.
- `hosted/server/server.mjs` serves the player and makes those requests. It only fetches YouTube, googlevideo, Spotify and the lyric providers, only for its own pages. It passes cookies only to YouTube and Spotify, and stores none.
- `Dockerfile` fetches ReChord fresh, adds `hosted/` (`overlay/prepare.mjs`), builds the player and starts the server; `render.yaml` tells Render to run it.

ReChord is GPL-3.0; so is this.
