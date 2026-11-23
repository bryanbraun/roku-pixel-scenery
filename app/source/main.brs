' Entry point for a Roku screensaver.
'
' Screensavers must use RunScreenSaver(); Main() and RunUserInterface() are
' prohibited. The OS creates a fresh BrightScript context for the screensaver
' and closes it when the user presses any remote button.
sub RunScreenSaver()
    screen = CreateObject("roSGScreen")
    port = CreateObject("roMessagePort")
    screen.SetMessagePort(port)

    screen.CreateScene("DuskScene")
    screen.Show()

    while true
        msg = Wait(0, port)
        if type(msg) = "roSGScreenEvent" and msg.IsScreenClosed() then return
    end while
end sub
