# Every update asks the European Central Bank for the whole history of the currencies

**Reason:** the service answers in anything from an instant to about a minute, and the size of the request is not what
decides it: measured while it was slow, a few days took as long as the whole history or longer.
**Rejected:** asking only for the days missing since the last update. It would add the merging of both parts without
shortening the wait.
