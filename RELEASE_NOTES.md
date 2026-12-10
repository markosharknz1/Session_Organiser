## Game Scheduler v1.0.24

Membership tools for the start of a new membership year, and "New" on the committee report now follows the check-in tickbox.

### Installing

1. Download **`GameScheduler-v1.0.24.zip`** below.
2. **Before extracting it:** right-click the ZIP > **Properties** > tick **Unblock** (bottom right) > **OK**. Without it, a Windows 11 PC with Smart App Control turned on refuses to run anything from the ZIP, and other PCs show a warning.
3. Extract the ZIP anywhere - it's only the download - and double-click **`Game Scheduler.cmd`** inside the extracted folder.
4. A setup window opens: choose where to install (the default is `C:\Apps\Game_Scheduler` - anywhere is fine **except your Documents folder or anything OneDrive syncs**), tick whether you want a desktop shortcut, and click **Install and start**.

Nothing is downloaded and nothing is installed on the computer - the app and its Node.js runtime are all in the ZIP. You can delete the downloaded folder afterwards.

**Upgrading:** run the new `Game Scheduler.cmd` and choose the folder your existing copy is in (`C:\Apps\Game_Scheduler` unless you changed it) - it's upgraded in place and your `game_scheduler.db` (the club's entire roster and history) is kept.

### What's new

- **Settings > Membership.** A new section in the Settings menu for changing membership status in bulk:
  - **Set all members to Guest.** One button puts every Member back to Guest. It asks first and says how many players will change. Lapsed members are left as they are unless you tick the box to include them.
  - **Update membership from a list.** Load a CSV file with two columns, **Name** and **Member type** (*Member*, *Guest* or *Lapsed*), or paste the list. You see a preview of exactly who will change before anything does, then click **Update**.
  - **Download the current list.** Every player with their member type, in the same two-column format - change the ones you need in Excel and load it back in.

  The list is matched to players by name (capitals and extra spaces don't matter, and "Smith, Jane" is read as Jane Smith). It only ever changes the membership status of players already in the Player Database: a name it can't find, a name two players share, or a member type it doesn't recognise is listed for you and left alone. Nobody is created and nothing else on a player's record changes.

  ```
  Name,Member type
  Jane Smith,Member
  Sam Lee,Member
  ```

### What's changed

- **"New" on the committee report means the tickbox.** The committee report (History page) used to call a player New when their first recorded session fell inside the date range - so a club that started using the app this year saw long-standing members marked New, and a report with no dates marked everyone. A player is now New only when **Visitor / New Member** was ticked for them at check-in on a night in the range. "Came back" counts their sessions from that night on.

### What's fixed

- **Lower-case grades in a player import.** A grade typed as `b` in the import CSV used to be treated as missing and fall back to C. It is now read as B. (The import has always taken a `skill_level` column, A to E; blank becomes C.)

### Notes

- Both membership changes take a backup first and won't go ahead if the backup can't be written. To undo one, use **Database backups** on the Player Database page.
- Your roster and history live in one local file (`game_scheduler.db`) - not included in this release, but backed up automatically to `Documents\GameScheduler\backups` every time the app opens.
