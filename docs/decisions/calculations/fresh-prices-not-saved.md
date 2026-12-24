# Newer prices are shown throughout the app, but never saved to the file

**Reason:** a price belongs inside its security, so saving it would mean rewriting existing data instead of appending.
It would also write on every opening, which invites conflicts with the desktop, and the desktop downloads the same
prices by itself.
**Cost:** they are requested again every time, and the figures differ from the desktop's until it updates its own.
**Rejected:** using them only for the total, which would then not match the gain or the chart.
