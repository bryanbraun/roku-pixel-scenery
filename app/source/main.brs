' Entry point for a Roku screensaver.
'
' Screensavers must use RunScreenSaver(); Main() and RunUserInterface() are
' prohibited. The OS creates a fresh BrightScript context for the screensaver
' and closes it when the user presses any remote button.
sub RunScreenSaver()
    PlayScene("alpine-dawn")
end sub
