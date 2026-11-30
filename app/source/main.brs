' Entry point for a Roku screensaver.
'
' Screensavers must use RunScreenSaver(); Main() and RunUserInterface() are
' prohibited. The OS creates a fresh BrightScript context for the screensaver
' and closes it when the user presses any remote button.
'
' Plays one scene, picked at random from the ones in the package, each time the
' screensaver starts. `make deploy SCENE=<id>` packages only one scene, to preview it.
sub RunScreenSaver()
    fs = CreateObject("roFileSystem")
    ids = []
    for each name in ListDir("pkg:/scenes")
        if fs.Exists("pkg:/scenes/" + name + "/meta.json") then ids.Push(name)
    end for
    if ids.Count() = 0 then
        print "pixel-scenery: no scenes in pkg:/scenes"
        return
    end if
    ids.Sort()

    ' Rnd's sequence may repeat between starts, so mix in the clock.
    now = CreateObject("roDateTime")
    pick = (now.GetMilliseconds() + Rnd(1000)) mod ids.Count()
    print "pixel-scenery: playing "; ids[pick]; " ("; ids.Count(); " scenes)"
    PlayScene(ids[pick])
end sub
