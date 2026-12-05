# Studio Session

Seamless Chat-to-Studio transition, bounded auto-error-repair (max 3 attempts),
and guaranteed recovery of already-open preview iframes after startup crashes.

## Story: Transition from calm chat to self-healing Vivari Studio

> As a builder, I want my chat prompt to open the live browser Studio, recover
> automatically from startup or runtime errors within a bounded retry budget,
> and reload a crashed preview iframe while preserving live DOM during healthy HMR.

### A studio session tracks lifecycle phase, bounded repair count, and iframe recovery nonce

```quint
type StudioPhase = ChatHome | StudioBooting | StudioReady | AutoRepairing | ManualError

type StudioSession = {
  phase: StudioPhase,
  repairAttempts: int,
  visibleCrashed: bool,
  recoveryNonce: int
}

pure val maxRepairAttempts = 3

pure val initial: StudioSession = {
  phase: ChatHome,
  repairAttempts: 0,
  visibleCrashed: false,
  recoveryNonce: 0
}
```

### Opening Studio moves from calm chat home into booting

```quint
pure def canOpenStudio(s: StudioSession): bool = s.phase == ChatHome

pure def openStudio(s: StudioSession): StudioSession =
  { ...s, phase: StudioBooting, repairAttempts: 0, visibleCrashed: false }
```

### A healthy boot marks the Studio ready

```quint
pure def canMarkReady(s: StudioSession): bool = s.phase == StudioBooting

pure def markReady(s: StudioSession): StudioSession =
  { ...s, phase: StudioReady, visibleCrashed: false }
```

### Reporting a preview crash starts bounded auto-repair and flags the visible iframe

```quint
pure def canReportCrash(s: StudioSession): bool =
  (s.phase == StudioBooting or s.phase == StudioReady) and s.repairAttempts < maxRepairAttempts

pure def reportCrash(s: StudioSession): StudioSession =
  {
    ...s,
    phase: AutoRepairing,
    repairAttempts: s.repairAttempts + 1,
    visibleCrashed: true
  }
```

### Completing repair reloads the visible iframe when crashed and blank, or preserves DOM on healthy HMR

```quint
pure def canCompleteRepair(s: StudioSession, visibleHealthy: bool): bool =
  s.phase == AutoRepairing

pure def completeRepair(s: StudioSession, visibleHealthy: bool): StudioSession =
  {
    ...s,
    phase: StudioReady,
    visibleCrashed: false,
    recoveryNonce: if (s.visibleCrashed and not(visibleHealthy)) s.recoveryNonce + 1 else s.recoveryNonce
  }
```

### A failed repair attempt retries up to the budget before escalating to manual error

```quint
pure def canFailRepair(s: StudioSession): bool = s.phase == AutoRepairing

pure def failRepair(s: StudioSession): StudioSession =
  if (s.repairAttempts < maxRepairAttempts)
    { ...s, repairAttempts: s.repairAttempts + 1 }
  else
    { ...s, phase: ManualError }
```

### Manual retry resets the repair budget and forces a fresh preview boot

```quint
pure def canManualRetry(s: StudioSession): bool = s.phase == ManualError

pure def manualRetry(s: StudioSession): StudioSession =
  {
    phase: StudioBooting,
    repairAttempts: 0,
    visibleCrashed: false,
    recoveryNonce: s.recoveryNonce + 1
  }
```

### Auto-repair attempts never exceed the budget and nonce never decreases

```quint
pure def alwaysBoundsHold(s: StudioSession): bool =
  s.repairAttempts >= 0
    and s.repairAttempts <= maxRepairAttempts
    and s.recoveryNonce >= 0
```

### A ready Studio never leaves the visible preview flagged as crashed

```quint
pure def alwaysReadyIsNotCrashed(s: StudioSession): bool =
  s.phase == StudioReady implies not(s.visibleCrashed)
```

### Recovery nonce never moves backward

```quint
pure def stepNonceMonotonic(before: StudioSession, after: StudioSession): bool =
  after.recoveryNonce >= before.recoveryNonce
```

### Completing repair on a crashed blank iframe bumps the recovery nonce, while healthy HMR preserves it

```quint
pure def lawBlankCrashBumpsNonce(s: StudioSession): bool =
  (s.phase == AutoRepairing and s.visibleCrashed) implies (
    completeRepair(s, false).recoveryNonce == s.recoveryNonce + 1
      and completeRepair(s, true).recoveryNonce == s.recoveryNonce
  )
```

### Studio can recover a crashed blank iframe back to ready

```quint
pure def sometimesRecoveredBlankIframe(s: StudioSession): bool =
  s.phase == StudioReady and s.recoveryNonce >= 1
```

### Studio escalates to manual error once all repair attempts are exhausted

```quint
pure def sometimesManualErrorAfterBudget(s: StudioSession): bool =
  s.phase == ManualError and s.repairAttempts == maxRepairAttempts
```
