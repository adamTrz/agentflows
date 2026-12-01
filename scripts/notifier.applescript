-- Flows notifications. Started by the server with pending.txt (title, text, link): shows it.
-- Started by a click on its notification (no pending.txt): opens the last link in the browser.
on run
	set dir to do shell script "dirname " & quoted form of POSIX path of (path to me)
	set pendingFile to dir & "/pending.txt"
	set lastFile to dir & "/last.txt"
	if (do shell script "test -f " & quoted form of pendingFile & " && echo yes || echo no") is "yes" then
		set parts to paragraphs of (read POSIX file pendingFile as «class utf8»)
		do shell script "mv -f " & quoted form of pendingFile & " " & quoted form of lastFile
		display notification (item 2 of parts) with title (item 1 of parts)
		delay 1
	else
		try
			open location (item 3 of paragraphs of (read POSIX file lastFile as «class utf8»))
		end try
	end if
end run
