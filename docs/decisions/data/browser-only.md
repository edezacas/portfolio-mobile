# Everything runs in the browser, except asking Yahoo for prices

**Reason:** there is almost nothing to maintain, and the files, passwords and amounts pass through nobody else. Yahoo
does not let a web page read its answers, so a small proxy of our own asks for them; it only gets symbols and periods.
**Cost:** hosted without that proxy, the app only has the prices of the file.
**Rejected:** a provider that browsers may read, whose free plans have low daily limits or lack European exchanges; and
a shared spreadsheet, where every security has to be added by hand.
