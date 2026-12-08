' Replays a scene rendered offline by tools/render-scene.mjs.
'
' Scene data (pkg:/scenes/<id>/):
'   meta.json      cols, rows, fps, frameCount, ground ("#rrggbb"), tileCount,
'                  atlasCols, threshold, tracks[] (frameCount and stream offsets),
'                  and layouts[]: one per roScreen size, with the cell pitch, atlas
'                  file and slot size, crop offset (ox, oy), whole-pixel cell edges
'                  (xs, ys) and each cell's offset in its dot box (xo, yo)
'   atlas_<h>.png  opaque tiles in (slot x slot) slots; tile 0 is a blank cell
'   frames.bin     one or more tracks, each owning its own cells and looping on its
'                  own (the main track over the whole clip, short tracks for cells
'                  that repeat sooner). A track of P frames has P+1 records, as
'                  three streams (offsets in meta.tracks):
'                    counts  u16 LE per record: cells changed
'                    skips   u8 per changed cell: gap since the previous changed
'                            cell (255 = 255 more, then another skip byte)
'                    tiles   u8 per changed cell: its new tile
'                  Record 0 = frame 0; records 1..P-1 = changes per frame;
'                  record P = changes from its last frame back to its frame 0.
'
' Each screen update draws the changed cells' tiles into a persistent offscreen
' canvas, draws the visible part of the canvas to the screen, then swaps buffers.
' (A bitmap must not be modified after being drawn from until the next
' SwapBuffers, so the order matters.) The clock is time-based: if the device falls
' behind, several frames of changes are applied before a single screen update.
' Every track advances one record per frame and loops through its wrap record,
' forever.

' Tuning knobs.
function playerConfig() as Object
    return {
        fadeInMs: 1000      ' fade in from the ground color when the screensaver starts
        statsEverySec: 5    ' print timing stats to the debug console (port 8087); 0 = off
        statsAfterSec: 2    ' leave startup out of the stats
        stressTiles: 0      ' extra random tile draws per update, to measure headroom (scrambles the picture)
    }
end function

sub PlayScene(id as String)
    cfg = playerConfig()
    loadClock = CreateObject("roTimespan")
    dir = "pkg:/scenes/" + id + "/"

    meta = ParseJson(ReadAsciiFile(dir + "meta.json"))
    if meta = invalid then
        print "pixel-scenery: could not read "; dir; "meta.json"
        return
    end if
    frames = CreateObject("roByteArray")
    if not frames.ReadFile(dir + "frames.bin") then
        print "pixel-scenery: could not read "; dir; "frames.bin"
        return
    end if

    port = CreateObject("roMessagePort")
    screen = CreateObject("roScreen", true) ' double buffered, at the display resolution
    screen.SetMessagePort(port)
    sw = screen.GetWidth()
    sh = screen.GetHeight()

    ' The layout made for this screen size; otherwise the closest one, scaled.
    layout = invalid
    for each l in meta.layouts
        if l.width = sw and l.height = sh then layout = l
    end for
    scale = 1.0
    if layout = invalid then
        layout = meta.layouts[meta.layouts.Count() - 1]
        scale = sh / layout.height
        print "pixel-scenery: no layout for "; sw; "x"; sh; ", scaling the "; layout.height; "p layout by "; scale
    end if

    cols = meta.cols
    rows = meta.rows
    n = cols * rows
    tileCount = meta.tileCount

    atlas = CreateObject("roBitmap", dir + layout.atlas)
    if atlas = invalid then
        print "pixel-scenery: could not load "; layout.atlas
        return
    end if

    ' Cells come in a few sizes (whole-pixel edges of a fractional pitch), and sit
    ' at one of a few offsets in their dot box. Each distinct (offset, size) per
    ' column and per row is a "variant"; every tile gets a region per variant pair.
    colVar = cellVariants(layout.xs, layout.xo, cols)
    rowVar = cellVariants(layout.ys, layout.yo, rows)
    nColVar = colVar.list.Count()
    slot = layout.slot
    regions = CreateObject("roArray", rowVar.list.Count() * nColVar * tileCount, false)
    for each rv in rowVar.list
        for each cv in colVar.list
            for t = 0 to tileCount - 1
                sx = (t mod meta.atlasCols) * slot + 1 + cv.off
                sy = (t \ meta.atlasCols) * slot + 1 + rv.off
                regions.Push(CreateObject("roRegion", atlas, sx, sy, cv.size, rv.size))
            end for
        end for
    end for

    ' Per cell: canvas position, and the first region of its variant pair, so the
    ' hot loop is just lookups.
    xs = CreateObject("roArray", n, false)
    ys = CreateObject("roArray", n, false)
    base = CreateObject("roArray", n, false)
    for k = 0 to n - 1
        c = k mod cols
        r = k \ cols
        xs.Push(layout.xs[c])
        ys.Push(layout.ys[r])
        base.Push((rowVar.index[r] * nColVar + colVar.index[c]) * tileCount)
    end for

    ' The canvas holds the whole grid; only the part that lands on screen is drawn.
    canvas = CreateObject("roBitmap", { width: layout.gridW, height: layout.gridH, AlphaEnable: false })
    srcX = 0
    dstX = layout.ox
    if dstX < 0 then
        srcX = -dstX
        dstX = 0
    end if
    srcY = 0
    dstY = layout.oy
    if dstY < 0 then
        srcY = -dstY
        dstY = 0
    end if
    viewW = layout.gridW - srcX
    if viewW > layout.width - dstX then viewW = layout.width - dstX
    viewH = layout.gridH - srcY
    if viewH > layout.height - dstY then viewH = layout.height - dstY
    view = CreateObject("roRegion", canvas, srcX, srcY, viewW, viewH)
    letterbox = dstX > 0 or dstY > 0 or viewW < layout.width or viewH < layout.height

    ground = hexColor(meta.ground)
    groundRgb = ground and &hFFFFFF00
    frameMs = 1000.0 / meta.fps
    total = meta.frameCount

    canvas.Clear(ground)
    ' Per track: read positions in its three streams (see the top of this file),
    ' its length, the frame it's on, and where it resumes after its wrap (record 1).
    tracks = []
    for each t in meta.tracks
        rd = { frames: frames, co: t.countsOffset, so: t.skipsOffset, tos: t.tilesOffset, total: t.frameCount, cur: 0 }
        applyRecord(rd, canvas, xs, ys, base, regions)
        rd.resume = { co: rd.co, so: rd.so, tos: rd.tos }
        tracks.Push(rd)
    end for

    trackCount = tracks.Count()
    print "pixel-scenery: "; id; " screen "; sw; "x"; sh; ", pitch "; layout.pitch; " px, "; regions.Count(); " regions, "; total; " frames";
    print ", "; trackCount; " tracks, threshold "; meta.threshold; ", "; frames.Count(); " bytes, loaded in "; loadClock.TotalMilliseconds(); " ms"

    ' Memory monitoring, as Roku's Static Analysis asks (this follows the example in
    ' Roku's ifAppMemoryMonitor docs). The player's memory use is fixed once a scene is
    ' loaded, so there's nothing to free: warnings are only logged.
    memory = CreateObject("roAppMemoryMonitor")
    memory.SetMessagePort(port)
    if not memory.EnableMemoryWarningEvent(true) then
        deviceInfo = CreateObject("roDeviceInfo")
        deviceInfo.SetMessagePort(port)
        deviceInfo.EnableLowGeneralMemoryEvent(true)
    end if
    limit = memory.GetChannelMemoryLimit()
    print "pixel-scenery: memory "; memory.GetMemoryLimitPercent(); "% of the limit used, "; memory.GetChannelAvailableMemory(); " KB available";
    if limit <> invalid then print ", limit "; limit.maxForegroundMemory else print ""

    stats = newStats()
    statsClock = CreateObject("roTimespan")
    timer = CreateObject("roTimespan")
    clock = CreateObject("roTimespan")
    shown = 0   ' frames shown since start (keeps counting across loops)
    loops = 0   ' times the main track has wrapped
    dirty = true

    while true
        now = clock.TotalMilliseconds()
        due = Int(now / frameMs)

        ' --- apply every frame that is due ---------------------------------------
        timer.Mark()
        changed = 0
        applied = 0
        while shown < due
            for each rd in tracks
                changed = changed + applyRecord(rd, canvas, xs, ys, base, regions)
                if rd.cur = rd.total - 1 then
                    ' that was the wrap record: this track is at its frame 0 again
                    rd.co = rd.resume.co
                    rd.so = rd.resume.so
                    rd.tos = rd.resume.tos
                    rd.cur = 0
                else
                    rd.cur = rd.cur + 1
                end if
            end for
            if tracks[0].cur = 0 then loops = loops + 1
            shown = shown + 1
            applied = applied + 1
        end while
        if applied > 0 then
            for j = 1 to cfg.stressTiles
                k = Rnd(n) - 1
                canvas.DrawObject(xs[k], ys[k], regions[base[k] + Rnd(tileCount) - 1])
            end for
            dirty = true
        end if
        applyMs = timer.TotalMilliseconds()

        ' --- present (only when something changed) ---------------------------------
        if dirty then
            timer.Mark()
            screen.SetAlphaEnable(false)
            if letterbox then screen.Clear(ground)
            if scale = 1.0 then
                screen.DrawObject(dstX, dstY, view)
            else
                screen.DrawScaledObject(Int(dstX * scale), Int(dstY * scale), scale, scale, view)
            end if
            if now < cfg.fadeInMs then
                screen.SetAlphaEnable(true)
                screen.DrawRect(0, 0, sw, sh, groundRgb or Int(255 * (1 - now / cfg.fadeInMs)))
            end if
            screen.SwapBuffers()
            presentMs = timer.TotalMilliseconds()
            dirty = now < cfg.fadeInMs

            ' --- stats -----------------------------------------------------------
            if cfg.statsEverySec > 0 and now >= cfg.statsAfterSec * 1000 then
                stats.updates = stats.updates + 1
                stats.frames = stats.frames + applied
                stats.changed = stats.changed + changed
                stats.applyMs = stats.applyMs + applyMs
                stats.presentMs = stats.presentMs + presentMs
                if applyMs + presentMs > stats.maxMs then stats.maxMs = applyMs + presentMs
                if statsClock.TotalSeconds() >= cfg.statsEverySec then
                    printStats(stats, statsClock.TotalMilliseconds(), frameMs, loops)
                    stats = newStats()
                    statsClock.Mark()
                end if
            end if
        end if

        ' --- sleep until the next frame is due (any remote key ends the screensaver)
        waitMs = Int((shown + 1) * frameMs - clock.TotalMilliseconds()) + 1
        if waitMs < 1 then waitMs = 1
        msg = Wait(waitMs, port)
        msgType = type(msg)
        if msgType = "roUniversalControlEvent" then return
        if msgType = "roAppMemoryNotificationEvent" then print "pixel-scenery: memory warning, "; msg.GetInfo().memoryUsagePercent; "% of the limit used"
        if msgType = "roDeviceInfoEvent" then
            info = msg.GetInfo()
            if info.generalMemoryLevel <> invalid then print "pixel-scenery: general memory level "; info.generalMemoryLevel
        end if
    end while
end sub

' Draws one frames.bin record into the canvas, advancing the read positions in
' rd; returns how many cells it changed.
function applyRecord(rd as Object, canvas as Object, xs as Object, ys as Object, base as Object, regions as Object) as Integer
    frames = rd.frames
    co = rd.co
    so = rd.so
    tos = rd.tos
    count = frames[co] + frames[co + 1] * 256
    k = -1
    for j = 1 to count
        skip = frames[so]
        so = so + 1
        while skip = 255
            k = k + 255
            skip = frames[so]
            so = so + 1
        end while
        k = k + skip + 1
        canvas.DrawObject(xs[k], ys[k], regions[base[k] + frames[tos]])
        tos = tos + 1
    end for
    rd.co = co + 2
    rd.so = so
    rd.tos = tos
    return count
end function

' Groups columns (or rows) by their (offset in dot box, size) pair.
'   returns { list: [{off, size}, ...], index: [variant index per column] }
function cellVariants(edges as Object, offsets as Object, count as Integer) as Object
    seen = {}
    list = []
    index = CreateObject("roArray", count, false)
    for i = 0 to count - 1
        size = edges[i + 1] - edges[i]
        key = offsets[i].ToStr() + "," + size.ToStr()
        if not seen.DoesExist(key) then
            seen[key] = list.Count()
            list.Push({ off: offsets[i], size: size })
        end if
        index.Push(seen[key])
    end for
    return { list: list, index: index }
end function

function newStats() as Object
    return { updates: 0, frames: 0, changed: 0, applyMs: 0, presentMs: 0, maxMs: 0 }
end function

sub printStats(s as Object, elapsedMs as Integer, frameMs as Float, loops as Integer)
    if s.updates = 0 or s.frames = 0 then return
    expected = Int(elapsedMs / frameMs)
    print "pixel-scenery stats: "; s.updates; " updates for "; s.frames; " frames ("; expected; " expected)";
    print ", avg changes "; Int(s.changed / s.frames);
    print ", avg apply "; Int(s.applyMs / s.updates); " ms, avg present "; Int(s.presentMs / s.updates); " ms";
    print ", max "; s.maxMs; " ms (budget "; Int(frameMs); " ms), loops "; loops
end sub

' "#rrggbb" -> &hRRGGBBFF
function hexColor(s as String) as Integer
    digits = "0123456789abcdef"
    h = LCase(Mid(s, 2, 6))
    v = 0
    for i = 1 to 6
        v = (v << 4) or (Instr(1, digits, Mid(h, i, 1)) - 1)
    end for
    return (v << 8) or &hFF
end function
