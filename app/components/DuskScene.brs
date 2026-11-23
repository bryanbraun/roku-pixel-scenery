' Screen is authored at 1920x1080 (ui_resolutions=fhd).
' Constants live in a function because BrightScript has no top-level consts.
function sceneConfig() as Object
    return {
        width: 1920
        height: 1080
        skyBands: 36
        skyTop: [&h1B, &h12, &h3F]     ' deep indigo
        skyBottom: [&hF2, &h8C, &h5A]  ' warm dusk orange
        titleWidth: 600
        titleMinY: 80
        titleMaxY: 620                 ' stay above the horizon
    }
end function

sub init()
    m.config = sceneConfig()
    m.top.backgroundColor = "0x140F2EFF"
    m.top.backgroundURI = ""

    buildSky()

    m.title = m.top.findNode("title")
    m.driftAnim = m.top.findNode("driftAnim")
    m.driftInterp = m.top.findNode("driftInterp")

    m.driftTimer = m.top.findNode("driftTimer")
    m.driftTimer.observeField("fire", "onDriftTimer")
    m.driftTimer.control = "start"

    m.top.findNode("sunAnim").control = "start"
end sub

' Draws a vertical gradient as a stack of solid Rectangles.
sub buildSky()
    cfg = m.config
    sky = m.top.findNode("sky")
    bandHeight = cfg.height \ cfg.skyBands

    for i = 0 to cfg.skyBands - 1
        t = i / (cfg.skyBands - 1)
        band = sky.createChild("Rectangle")
        band.width = cfg.width
        band.height = bandHeight
        band.translation = [0, i * bandHeight]
        band.color = lerpColor(cfg.skyTop, cfg.skyBottom, t)
    end for
end sub

' Moves the title to a random on-screen position (burn-in protection).
sub onDriftTimer()
    cfg = m.config
    x = Rnd(cfg.width - cfg.titleWidth) - 1
    y = cfg.titleMinY + Rnd(cfg.titleMaxY - cfg.titleMinY) - 1
    m.driftInterp.keyValue = [m.title.translation, [x, y]]
    m.driftAnim.control = "start"
end sub

' Linear interpolation between two [r, g, b] colors -> "0xRRGGBBFF" string.
function lerpColor(a as Object, b as Object, t as Float) as String
    out = "0x"
    for c = 0 to 2
        out = out + hexByte(Int(a[c] + (b[c] - a[c]) * t))
    end for
    return out + "FF"
end function

function hexByte(n as Integer) as String
    digits = "0123456789ABCDEF"
    return Mid(digits, (n \ 16) + 1, 1) + Mid(digits, (n mod 16) + 1, 1)
end function
