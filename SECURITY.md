# Security policy

## Reporting a vulnerability

Please report security issues privately through GitHub's
[private vulnerability reporting](https://github.com/Flickwire/steam-playtime-mcp/security/advisories/new).
Do not open a public issue.

Include what you found, how to reproduce it, and the impact you expect. You should get an
acknowledgement within 7 days.

## Scope

In scope: the Worker at `playlog.blueskye.co.uk`, its OAuth flow, and the code in this repository.

Out of scope: Steam, Valve's APIs and Claude itself. Report those to Valve or Anthropic.

## What the service holds

The only user data stored is each user's SteamID, linked to their OAuth grant. Play history is
fetched on demand and cached for at most 15 minutes. Logs never contain SteamIDs, game names,
tokens or the Steam API key.
