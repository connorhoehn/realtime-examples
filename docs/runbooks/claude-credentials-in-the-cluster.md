# The Claude credentials the pipeline pods use

The document agent (`/doc`), the doc bot and the other Claude-backed pipeline
steps shell out to the `claude` CLI **inside the platform-api pod**. That CLI
needs credentials, and it gets them from a copy of the host's, mounted in.

## How they get there

`tilt trigger claude-creds-extract` reads the macOS Keychain entry
`Claude Code-credentials`, writes it to `./.tilt-claude/.credentials.json`
(gitignored), and copies `~/.claude.json` beside it. The Tiltfile mounts that
directory into the pod at `/root/.claude` as a **writable hostPath**.

## The failure you will actually hit

A run fails with:

```
plan step failed (claude-code, haiku): claude exited 1: Not logged in · Please run /login
```

There is no terminal in the pod to run `/login` in. What has happened is one
of two things, and they look identical from the chat:

1. **The access token expired.** The snapshot is taken once at tilt-up and the
   token rotates roughly hourly.
2. **The pod corrupted the file refreshing it.** This is the one worth
   knowing. The CLI in the pod *does* refresh when it finds an expired token —
   observed 2026-09-16, `expiresAt` moved from 15:05 to 19:00 — but it writes
   the file back **with an empty `refreshToken`**. Every call after that
   reports "Not logged in", including the one that triggered the refresh, and
   the file can no longer refresh itself. Because the mount is a writable
   hostPath, the damage lands on the host's copy too.

Diagnose by looking at the file rather than guessing:

```sh
POD=$(kubectl get pods -n realtime-examples -o name | grep platform-api | cut -d/ -f2)
kubectl exec -n realtime-examples "$POD" -- cat /root/.claude/.credentials.json \
  | python3 -c 'import sys,json,datetime;o=json.load(sys.stdin);o=o.get("claudeAiOauth",o);\
print("expires", datetime.datetime.fromtimestamp(o.get("expiresAt",0)/1000).strftime("%H:%M"),\
"| refreshToken:", bool(o.get("refreshToken")))'
```

`refreshToken: False` is case 2.

## The fix, either way

Re-extract from the Keychain. The mount is a hostPath, so the pod sees the new
file immediately — no restart:

```sh
tilt trigger claude-creds-extract      # or the same command by hand:
security find-generic-password -s "Claude Code-credentials" -w > .tilt-claude/.credentials.json
chmod 600 .tilt-claude/.credentials.json
```

Then confirm from inside the pod:

```sh
kubectl exec -n realtime-examples "$POD" -- sh -c 'cd /tmp && claude -p "reply OK" --model haiku'
```

## What has NOT been decided

The corruption in case 2 will keep happening, because two processes — your own
Claude Code and the pod's CLI — are refreshing against the same OAuth refresh
token. Three ways out, none of them taken yet because they are trade-offs
rather than fixes:

- **Mount read-only.** The pod can no longer corrupt the file, but it also
  can no longer refresh, so it fails at every host token rotation and needs a
  re-extract each time. Predictable, and more frequent.
- **Give the pod its own credential** (an `ANTHROPIC_API_KEY`). Clean, no
  sharing, no rotation race — needs a key somebody has to provision.
- **Re-extract on a timer** on the host. Papers over it without deciding
  anything, and still races with the pod's own refresh.
