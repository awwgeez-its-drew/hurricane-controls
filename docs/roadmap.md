# Roadmap / ideas

Things we may do in a future update. Nothing here is promised or scheduled; it is a place to
remember ideas so they aren't lost.

## Next update (maybe)

- **PDS pill for Tornado Watches.** NWS marks a "Particularly Dangerous Situation" Tornado Watch
  in its text, but neither firmware nor the dashboards have a field for it, so today it shows as a
  plain "Tornado Watch". Idea: detect PDS in the watch (the headline / description), carry it as a
  tag, and show a **PDS** pill next to the watch in the Windows app, the Android app and both
  boards' web UIs. Needs a small firmware change on the Weather Watcher (and the main board's
  alert display) so every screen matches. A display-only change: watches never trigger the siren.
