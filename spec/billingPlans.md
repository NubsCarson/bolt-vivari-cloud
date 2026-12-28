# Billing Plans

One paid plan per customer, renewals, refunds and disputes for the monthly
Pro and Scale plans.

## Story: Keep one paid plan per customer

> As a paying customer, I want one plan that I can change, renew and end, so
> that I pay once, keep what I paid for, and lose only what was refunded.

A plan is what Stripe charges every month. The tier comes from the price
Stripe charges. An old label on the plan counts only when that price is not
on the price list. A customer has one plan. A second one
can only come from before this rule or from outside the shop. It is recorded
for the owner, and the app never cancels or refunds it by itself.

Moving to Scale charges the rest of the month today, after the amount was
shown, and gives the same amount as credit. Moving to Pro charges nothing
today. Scale stays until the paid month ends.

A refund takes back the credit of the refunded payment and nothing else. The
plan ends when everything paid for its month was refunded. After that or after
a lost dispute the app asks Stripe to pause future charges for that plan and to
stop collecting its unpaid invoices. The request is repeated until Stripe
confirms it, and the owner can undo it in Stripe.

### A customer has at most two plans on record and uses the better paid one

Tier 1 is Pro and tier 2 is Scale. Tier 0 means that no paid plan is in use.

```quint
type PlanState = NotBought | Paid | Renewing | Unpaid | Over

type CustomerPlans = {
  first: PlanState,
  firstTier: int,
  second: PlanState,
  secondTier: int,
  frozen: bool,
  locked: bool,
  inUse: int
}

pure val initial: CustomerPlans = {
  first: NotBought,
  firstTier: 0,
  second: NotBought,
  secondTier: 0,
  frozen: false,
  locked: false,
  inUse: 0
}

pure val tierValues = Set(0, 1, 2, 3)
pure val whichValues = Set(0, 1, 2)

pure def isUsable(p: PlanState): bool = p == Paid or p == Renewing

pure def isRunning(p: PlanState): bool = p == Paid or p == Renewing or p == Unpaid

pure def usableTier(p: PlanState, tier: int): int = if (isUsable(p)) tier else 0

pure def bestTier(first: PlanState, firstTier: int, second: PlanState, secondTier: int, frozen: bool): int =
  if (frozen) 0
  else if (usableTier(first, firstTier) >= usableTier(second, secondTier)) usableTier(first, firstTier)
  else usableTier(second, secondTier)
```

### A plan is sold only to a customer who has no running plan and is not frozen

```quint
pure def canBuyPlan(c: CustomerPlans, tier: int): bool =
  (tier == 1 or tier == 2)
    and not(c.frozen)
    and not(isRunning(c.first))
    and c.second == NotBought

pure def buyPlan(c: CustomerPlans, tier: int): CustomerPlans =
  if (c.first == NotBought)
    { ...c, first: Paid, firstTier: tier, inUse: bestTier(Paid, tier, c.second, c.secondTier, c.frozen) }
  else
    { ...c, second: Paid, secondTier: tier, inUse: bestTier(c.first, c.firstTier, Paid, tier, c.frozen) }
```

### A second plan from outside the shop never lowers the better one

```quint
pure def canFindSecondPlan(c: CustomerPlans, tier: int): bool =
  (tier == 1 or tier == 2) and isRunning(c.first) and c.second == NotBought

pure def findSecondPlan(c: CustomerPlans, tier: int): CustomerPlans =
  { ...c, second: Paid, secondTier: tier, inUse: bestTier(c.first, c.firstTier, Paid, tier, c.frozen) }
```

### Moving to Scale changes the running Pro plan and starts no second one

```quint
pure def canUpgradePlan(c: CustomerPlans): bool =
  not(c.frozen)
    and ((c.first == Paid and c.firstTier == 1 and not(isRunning(c.second)))
      or (c.second == Paid and c.secondTier == 1 and not(isRunning(c.first))))

pure def upgradePlan(c: CustomerPlans): CustomerPlans =
  if (c.first == Paid) { ...c, firstTier: 2, inUse: 2 } else { ...c, secondTier: 2, inUse: 2 }
```

### A renewal keeps the plan in use while Stripe collects the payment

The normal collection time is short. Access ends three days after the paid
month when no payment arrived, and at once when Stripe reports that the
payment failed. The new month's credit is given only when it is paid.

```quint
pure val renewalGraceDays = 3

pure def canStartRenewal(c: CustomerPlans, which: int): bool =
  (which == 1 and c.first == Paid) or (which == 2 and c.second == Paid)

pure def startRenewal(c: CustomerPlans, which: int): CustomerPlans =
  if (which == 1) { ...c, first: Renewing } else { ...c, second: Renewing }

pure def canPayRenewal(c: CustomerPlans, which: int): bool =
  (which == 1 and (c.first == Renewing or c.first == Unpaid))
    or (which == 2 and (c.second == Renewing or c.second == Unpaid))

pure def payRenewal(c: CustomerPlans, which: int): CustomerPlans =
  if (which == 1)
    { ...c, first: Paid, inUse: bestTier(Paid, c.firstTier, c.second, c.secondTier, c.frozen) }
  else
    { ...c, second: Paid, inUse: bestTier(c.first, c.firstTier, Paid, c.secondTier, c.frozen) }

pure def canFailRenewal(c: CustomerPlans, which: int): bool =
  (which == 1 and c.first == Renewing) or (which == 2 and c.second == Renewing)

pure def failRenewal(c: CustomerPlans, which: int): CustomerPlans =
  if (which == 1)
    { ...c, first: Unpaid, inUse: bestTier(Unpaid, c.firstTier, c.second, c.secondTier, c.frozen) }
  else
    { ...c, second: Unpaid, inUse: bestTier(c.first, c.firstTier, Unpaid, c.secondTier, c.frozen) }
```

### Ending or refunding one plan leaves the other plan alone

```quint
pure def canEndPlan(c: CustomerPlans, which: int): bool =
  (which == 1 and isRunning(c.first)) or (which == 2 and isRunning(c.second))

pure def endPlan(c: CustomerPlans, which: int): CustomerPlans =
  if (which == 1)
    { ...c, first: Over, inUse: bestTier(Over, c.firstTier, c.second, c.secondTier, c.frozen) }
  else
    { ...c, second: Over, inUse: bestTier(c.first, c.firstTier, Over, c.secondTier, c.frozen) }

pure def canRefundPlan(c: CustomerPlans, which: int): bool =
  (which == 1 and c.first == Paid) or (which == 2 and c.second == Paid)

pure def refundPlan(c: CustomerPlans, which: int): CustomerPlans =
  if (which == 1)
    { ...c, first: Over, inUse: bestTier(Over, c.firstTier, c.second, c.secondTier, c.frozen) }
  else
    { ...c, second: Over, inUse: bestTier(c.first, c.firstTier, Over, c.secondTier, c.frozen) }
```

### A dispute freezes the account, winning restores it and losing locks it

```quint
pure def canOpenDispute(c: CustomerPlans): bool = not(c.frozen) and c.first != NotBought

pure def openDispute(c: CustomerPlans): CustomerPlans = { ...c, frozen: true, inUse: 0 }

pure def canWinDispute(c: CustomerPlans): bool = c.frozen and not(c.locked)

pure def winDispute(c: CustomerPlans): CustomerPlans =
  { ...c, frozen: false, inUse: bestTier(c.first, c.firstTier, c.second, c.secondTier, false) }

pure def canLoseDispute(c: CustomerPlans): bool = c.frozen and not(c.locked)

pure def loseDispute(c: CustomerPlans): CustomerPlans =
  {
    ...c,
    first: if (isRunning(c.first)) Over else c.first,
    second: if (isRunning(c.second)) Over else c.second,
    locked: true
  }
```

### A paid or renewing plan is always in use unless the account is frozen

```quint
pure def alwaysPaidPlanIsInUse(c: CustomerPlans): bool =
  (not(c.frozen) and isUsable(c.first) implies c.inUse >= c.firstTier)
    and (not(c.frozen) and isUsable(c.second) implies c.inUse >= c.secondTier)
```

### Nothing is in use without a paid plan

```quint
pure def alwaysNothingInUseWithoutPaidPlan(c: CustomerPlans): bool =
  c.inUse > 0 implies not(c.frozen) and (isUsable(c.first) or isUsable(c.second))
```

### A locked account has no running plan

```quint
pure def alwaysLockedHasNoPlan(c: CustomerPlans): bool =
  c.locked implies c.frozen and not(isRunning(c.first)) and not(isRunning(c.second))
```

### The shop never sells a plan while another one is running

```quint
pure def stepShopSellsOnePlan(before: CustomerPlans, via: str, after: CustomerPlans): bool =
  via == "buyPlan" implies not(isRunning(before.first)) and not(isRunning(before.second))
```

### A notice about one plan never changes the other one

```quint
pure def stepOtherPlanStays(before: CustomerPlans, via: str, after: CustomerPlans): bool =
  via == "loseDispute"
    or (before.first == after.first and before.firstTier == after.firstTier)
    or (before.second == after.second and before.secondTier == after.secondTier)
```

### The remaining plan takes over when the better one ends

```quint
pure def sometimesRemainingPlanTakesOver(c: CustomerPlans): bool =
  c.first == Over and c.firstTier == 2 and c.second == Paid and c.inUse == 1

pure val eval_witness_sometimesRemainingPlanTakesOver = (
  ("buyPlan", 2),
  ("findSecondPlan", 1),
  ("endPlan", 1)
)
```

### Extra credit works without a plan unless the account is frozen

Extra credit never expires. The smallest amount that can start a request is
five cents.

```quint
pure val smallestRequest = 5

pure def paidAiIsOpen(frozen: bool, planInUse: int, extraCredit: int): bool =
  not(frozen) and (planInUse > 0 or extraCredit >= smallestRequest)

pure val extraCreditValues = Set(0, 4, 5, 1000)

pure def lawExtraCreditNeedsNoPlan(extraCredit: int): bool =
  extraCredit >= smallestRequest
    implies paidAiIsOpen(false, 0, extraCredit) and not(paidAiIsOpen(true, 0, extraCredit))
```
