# A movement is saved in the desktop's own file, only by appending to it

**Reason:** the file is the user's real data. What was already there stays byte for byte, including anything this app
does not understand.
**Cost:** if the desktop has the file open and saves it afterwards, the movement added here is lost, so the user has to
close it there first.
