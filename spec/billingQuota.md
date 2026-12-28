# Billing Quota

Credit holds, settlement ordering, hold release, and top-up balance safety for
hosted AI build turns.

## Story: Meter credits safely without overspend

> As a platform operator, I want pre-flight credit holds and post-stream
> settlement to debit monthly credits before rollover top-ups so that no user
> balance ever goes negative and concurrent requests cannot overspend.

### A quota account tracks monthly allowance, rollover top-ups, and active holds

Accounts begin with the Free tier monthly allowance of 150 credits, zero
top-up credits, and no active holds.

```quint
type QuotaAccount = {
  monthlyRemaining: int,
  topupRemaining: int,
  held: int,
  activeHolds: int,
  topupSpent: int
}

pure val initial: QuotaAccount = {
  monthlyRemaining: 150,
  topupRemaining: 0,
  held: 0,
  activeHolds: 0,
  topupSpent: 0
}

pure val amountValues = Set(2, 15, 30, 150)
pure val heldAmountValues = Set(2, 15, 30, 150)
pure val chargeValues = Set(0, 1, 15, 30, 150)
pure val creditsValues = Set(0, 50, 100)
```

### Pre-flight holds only succeed when total available balance covers them

```quint
pure def canReserveHold(a: QuotaAccount, amount: int): bool =
  amount > 0 and a.held + amount <= a.monthlyRemaining + a.topupRemaining

pure def reserveHold(a: QuotaAccount, amount: int): QuotaAccount =
  { ...a, held: a.held + amount, activeHolds: a.activeHolds + 1 }
```

### Settlement debits monthly credits before rollover top-ups and releases its hold

```quint
pure def canSettleHold(a: QuotaAccount, heldAmount: int, charge: int): bool =
  a.activeHolds > 0
    and heldAmount > 0
    and ((a.activeHolds == 1 and heldAmount == a.held) or (a.activeHolds > 1 and heldAmount < a.held))
    and charge >= 0
    and charge <= a.monthlyRemaining + a.topupRemaining - (a.held - heldAmount)

pure def settleHold(a: QuotaAccount, heldAmount: int, charge: int): QuotaAccount = {
  val monthlyDebit = if (charge <= a.monthlyRemaining) charge else a.monthlyRemaining
  val topupDebit = charge - monthlyDebit
  {
    monthlyRemaining: a.monthlyRemaining - monthlyDebit,
    topupRemaining: a.topupRemaining - topupDebit,
    held: a.held - heldAmount,
    activeHolds: a.activeHolds - 1,
    topupSpent: a.topupSpent + topupDebit
  }
}
```

### Aborted turns release their reserved hold cleanly without charging credits

```quint
pure def canReleaseHold(a: QuotaAccount, heldAmount: int): bool =
  a.activeHolds > 0
    and heldAmount > 0
    and ((a.activeHolds == 1 and heldAmount == a.held) or (a.activeHolds > 1 and heldAmount < a.held))

pure def releaseHold(a: QuotaAccount, heldAmount: int): QuotaAccount =
  { ...a, held: a.held - heldAmount, activeHolds: a.activeHolds - 1 }
```

### Top-up purchases add non-expiring rollover credits

```quint
pure def canTopUp(a: QuotaAccount, credits: int): bool = credits > 0

pure def topUp(a: QuotaAccount, credits: int): QuotaAccount =
  { ...a, topupRemaining: a.topupRemaining + credits }
```

### Balances, holds, and spend counters are never negative

```quint
pure def alwaysBalancesNeverNegative(a: QuotaAccount): bool =
  a.monthlyRemaining >= 0
    and a.topupRemaining >= 0
    and a.held >= 0
    and a.activeHolds >= 0
    and a.topupSpent >= 0
```

### Total active holds never exceed total remaining credits

```quint
pure def alwaysHeldWithinTotalBalance(a: QuotaAccount): bool =
  a.held <= a.monthlyRemaining + a.topupRemaining
```

### Zero active holds implies zero reserved credits

```quint
pure def alwaysZeroActiveMeansZeroHeld(a: QuotaAccount): bool =
  a.activeHolds == 0 implies a.held == 0
```

### Rollover top-up credits are never debited while monthly credits remain

```quint
pure def stepMonthlyDebitedBeforeTopup(before: QuotaAccount, after: QuotaAccount): bool =
  after.topupRemaining < before.topupRemaining implies after.monthlyRemaining == 0
```

### Rollover top-up credits can be spent once monthly credits are exhausted

```quint
pure def sometimesTopupSpentAfterMonthlyExhausted(a: QuotaAccount): bool =
  a.monthlyRemaining == 0 and a.topupSpent > 0

pure val eval_witness_sometimesTopupSpentAfterMonthlyExhausted = (
  ("topUp", 50),
  ("reserveHold", 150),
  ("settleHold", 150, 150),
  ("reserveHold", 15),
  ("settleHold", 15, 15)
)
```

### A payment gives its full amount as credit, and that credit costs less than the money that arrives

The price list says what a plan or a top-up gives, and that is what the
customer gets. The owner carries the card fees. Credit is spent at the
provider price plus 20 percent, so the full credit costs the owner five sixths
of it. Each customer can spend only what that customer paid, net of the
highest card fee. One customer's refund or dispute never stops another.

```quint
pure def aiCostOfCredit(credits: int): int = (credits * 100 + 119) / 120

pure def highestCardFee(paid: int): int = (paid * 61 + 999) / 1000 + 30

pure val paidValues = Set(0, 303, 1000, 2000, 2500, 6000, 10000)

pure def lawFullCreditIsCovered(paid: int): bool =
  paid >= 303 implies aiCostOfCredit(paid) <= paid - highestCardFee(paid)
```
