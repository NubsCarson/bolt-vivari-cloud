# Context Consent

Least-privilege Google SSO sign-in, explicit opt-in Gmail and Calendar sync,
and atomic 1-click revoke and data purge.

## Story: Protect personal email and calendar context with explicit consent

> As a user, I want Gmail and Calendar access to remain strictly opt-in after
> sign-in, and I want 1-click revoke to wipe all OAuth tokens, context
> profiles, and generated suggestions immediately.

### Consent starts signed out with no OAuth tokens or stored context

```quint
type ConsentState = {
  signedIn: bool,
  contextGranted: bool,
  hasOAuthTokens: bool,
  hasProfile: bool,
  activeSuggestions: int
}

pure val initial: ConsentState = {
  signedIn: false,
  contextGranted: false,
  hasOAuthTokens: false,
  hasProfile: false,
  activeSuggestions: 0
}

pure val suggestionCountValues = Set(0, 3, 4, 5, 6)
```

### Initial sign-in grants identity only and never enables context scopes

```quint
pure def canSignIn(c: ConsentState): bool = not(c.signedIn)

pure def signIn(c: ConsentState): ConsentState =
  { ...c, signedIn: true, hasOAuthTokens: true }
```

### Context sync requires explicit opt-in after sign-in

```quint
pure def canGrantContext(c: ConsentState): bool = c.signedIn and not(c.contextGranted)

pure def grantContext(c: ConsentState): ConsentState =
  { ...c, contextGranted: true, hasOAuthTokens: true }
```

### Syncing extracts a structured profile and between 3 and 5 suggestions

```quint
pure def canSyncContext(c: ConsentState, suggestionCount: int): bool =
  c.signedIn and c.contextGranted and suggestionCount >= 3 and suggestionCount <= 5

pure def syncContext(c: ConsentState, suggestionCount: int): ConsentState =
  { ...c, hasProfile: true, activeSuggestions: suggestionCount }
```

### Users can dismiss individual suggestion cards

```quint
pure def canDismissSuggestion(c: ConsentState): bool =
  c.hasProfile and c.activeSuggestions > 0

pure def dismissSuggestion(c: ConsentState): ConsentState =
  { ...c, activeSuggestions: c.activeSuggestions - 1 }
```

### One-click revoke clears consent, OAuth tokens, profile, and suggestions atomically

```quint
pure def canRevokeContext(c: ConsentState): bool =
  c.contextGranted or c.hasProfile or c.activeSuggestions > 0

pure def revokeContext(c: ConsentState): ConsentState =
  {
    ...c,
    contextGranted: false,
    hasOAuthTokens: false,
    hasProfile: false,
    activeSuggestions: 0
  }
```

### Context consent requires an authenticated session

```quint
pure def alwaysContextRequiresSignIn(c: ConsentState): bool =
  c.contextGranted implies c.signedIn
```

### Stored context profiles require active sign-in and explicit consent

```quint
pure def alwaysProfileRequiresConsent(c: ConsentState): bool =
  c.hasProfile implies (c.signedIn and c.contextGranted)
```

### Active suggestions exist only when a profile is present and stay bounded

```quint
pure def alwaysSuggestionsBoundedAndOwned(c: ConsentState): bool =
  (c.activeSuggestions > 0 implies c.hasProfile)
    and c.activeSuggestions >= 0
    and c.activeSuggestions <= 5
```

### Revoking context leaves no tokens, profile, or suggestions behind

```quint
pure def stepRevokeClearsEverything(before: ConsentState, via: str, after: ConsentState): bool =
  via == "revokeContext" implies (
    not(after.contextGranted)
      and not(after.hasOAuthTokens)
      and not(after.hasProfile)
      and after.activeSuggestions == 0
  )
```

### A user can sign in, opt in, and sync personalized build suggestions

```quint
pure def sometimesSyncedSuggestions(c: ConsentState): bool =
  c.hasProfile and c.activeSuggestions >= 3
```
