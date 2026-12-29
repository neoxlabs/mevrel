import Cocoa
import ApplicationServices
import Vision

/*
 * VisionCapture.swift —— Computer Use v2 原生视觉加速层 (macOS 11+)
 * ═══════════════════════════════════════════════════════════════════════════
 * 解决旧版 Computer Use 的 4 个核心性能与准确率瓶颈:
 *   1. 零进程 fork 内存抓帧 (CGWindowListCreateImage + NSBitmapImageRep):
 *      取代每次 fork `/usr/sbin/screencapture` CLI, 截帧从 150-400ms 压到 ~15-35ms。
 *   2. 原生硬件加速 Apple Vision OCR (VNRecognizeTextRequest, GPU/ANE):
 *      面对微信 / 飞书 / WPS / Canvas / 游戏等 axBlind 自绘应用, 自动提取所有可见文字与边界框,
 *      分配稳定编号 (role="OCRText", actionable=true), 让模型直接按 target 编号精准点击。
 *   3. Set-of-Marks (SoM) 编号标注图:
 *      直接在内存中用 CoreGraphics 叠绘编号边界框, 图标/密集菜单一目了然。
 *   4. 局部 1:1 高清放大 (region crop) + 快速视觉感知哈希 (visual_hash, ~15ms):
 *      让自绘 App / click_at 也能真实验证界面像素变化, 告别盲等跳过断言。
 */

struct CropRegion: Decodable {
    let x: Double
    let y: Double
    let w: Double
    let h: Double
}

/**
 * 找目标进程最靠前的有效窗口 (支持弹层/菜单/对话框优先感知, 过滤 0×0 幽灵窗)。
 */
func bestWindowInfo(pid: pid_t) -> (wid: CGWindowID, bounds: CGRect, isPopup: Bool)? {
    guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
        return nil
    }
    var mainCandidate: (CGWindowID, CGRect, Bool)? = nil
    for w in list {
        guard let owner = w[kCGWindowOwnerPID as String] as? pid_t, owner == pid,
              let layer = w[kCGWindowLayer as String] as? Int,
              let wid = w[kCGWindowNumber as String] as? CGWindowID,
              let b = w[kCGWindowBounds as String] as? [String: Any],
              let x = b["X"] as? Double, let y = b["Y"] as? Double,
              let width = b["Width"] as? Double, let height = b["Height"] as? Double,
              width >= 20, height >= 20 else { continue }
        let rect = CGRect(x: x, y: y, width: width, height: height)
        // CGWindowList 按从前到后排序: layer > 0 && <= 101 通常是菜单/弹层/Sheet
        if layer > 0 && layer <= 101 && width >= 40 && height >= 30 {
            return (wid, rect, true)
        }
        if layer == 0 && mainCandidate == nil {
            mainCandidate = (wid, rect, false)
        }
    }
    return mainCandidate
}

/**
 * 原生进程内抓取窗口 CGImage (零 fork/exec), 可选归一化或像素级 region 局部 1:1 裁剪。
 */
func captureWindowCGImage(wid: CGWindowID, region: CropRegion? = nil) -> CGImage? {
    guard let raw = CGWindowListCreateImage(
        .null,
        .optionIncludingWindow,
        wid,
        [.boundsIgnoreFraming, .bestResolution]
    ) else { return nil }

    guard let r = region, r.w > 0, r.h > 0 else { return raw }
    let iw = Double(raw.width)
    let ih = Double(raw.height)
    guard iw > 1, ih > 1 else { return raw }

    let isNorm = r.x >= 0 && r.y >= 0 && r.x <= 1.0 && r.y <= 1.0 && r.w <= 1.0 && r.h <= 1.0
    let cx = max(0, min(iw - 1, isNorm ? r.x * iw : r.x))
    let cy = max(0, min(ih - 1, isNorm ? r.y * ih : r.y))
    let cw = max(1, min(iw - cx, isNorm ? r.w * iw : r.w))
    let ch = max(1, min(ih - cy, isNorm ? r.h * ih : r.h))
    let cropRect = CGRect(x: floor(cx), y: floor(cy), width: ceil(cw), height: ceil(ch))
    return raw.cropping(to: cropRect) ?? raw
}

/**
 * 在内存中直接将 CGImage 编码为 JPEG 写盘 (避免 fork /usr/sbin/screencapture)。
 */
func saveCGImageAsJPEG(_ image: CGImage, to path: String, quality: Double = 0.82) -> Bool {
    let rep = NSBitmapImageRep(cgImage: image)
    guard let data = rep.representation(using: .jpeg, properties: [.compressionFactor: NSNumber(value: quality)]) else {
        return false
    }
    do {
        try data.write(to: URL(fileURLWithPath: path), options: .atomic)
        return true
    } catch {
        return false
    }
}

/**
 * 计算窗口画面的 16×16 感知差分哈希 (64 位 hex × 4 = 64 字符, ~15ms)。
 * 专用于 axBlind / click_at / Canvas 的像素级变化验证, 对亚像素抗锯齿抖动鲁棒。
 */
func computeVisualHash(_ image: CGImage) -> String? {
    let w = 17
    let h = 16
    var pixels = [UInt8](repeating: 0, count: w * h)
    guard let cs = CGColorSpace(name: CGColorSpace.linearGray),
          let ctx = CGContext(
              data: &pixels,
              width: w,
              height: h,
              bitsPerComponent: 8,
              bytesPerRow: w,
              space: cs,
              bitmapInfo: CGImageAlphaInfo.none.rawValue
          ) else { return nil }
    ctx.interpolationQuality = .low
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))

    // 16×16 = 256 bits -> 64 hex chars (dHash: 比较相邻像素灰度差)
    let hexChars: [Character] = Array("0123456789abcdef")
    var out = ""
    out.reserveCapacity(64)
    var nibble: UInt8 = 0
    var bit = 0
    for row in 0..<h {
        let base = row * w
        for col in 0..<16 {
            let diff = Int(pixels[base + col]) - Int(pixels[base + col + 1])
            // 阈值 2 抑制微小压缩/光标抗锯齿噪声
            if diff > 2 {
                nibble |= (1 << (3 - bit))
            }
            bit += 1
            if bit == 4 {
                out.append(hexChars[Int(nibble)])
                nibble = 0
                bit = 0
            }
        }
    }
    return out
}

/**
 * 硬件加速 Apple Vision OCR: 提取窗口中所有可见文字块, 映射到屏幕坐标并注册到 ElementTable。
 */
func runVisionOCR(on image: CGImage, windowBounds: CGRect, into table: ElementTable, maxItems: Int = 120) -> [Element] {
    var recognized: [VNRecognizedTextObservation] = []
    let request = VNRecognizeTextRequest { req, _ in
        if let obs = req.results as? [VNRecognizedTextObservation] {
            recognized = obs
        }
    }
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]
    request.usesLanguageCorrection = true

    let handler = VNImageRequestHandler(cgImage: image, options: [:])
    do {
        try handler.perform([request])
    } catch {
        return []
    }

    // 按视觉阅读顺序排 (从上到下, 同行从左到右)
    let sorted = recognized.sorted { a, b in
        let ay = 1.0 - a.boundingBox.midY
        let by = 1.0 - b.boundingBox.midY
        if abs(ay - by) > 0.018 { return ay < by }
        return a.boundingBox.minX < b.boundingBox.minX
    }

    var out: [Element] = []
    for obs in sorted {
        if out.count >= maxItems { break }
        guard let top = obs.topCandidates(1).first else { continue }
        let text = top.string.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty || top.confidence < 0.25 { continue }

        // Vision boundingBox 原点在左下角, 翻转到屏幕左上角坐标系
        let box = obs.boundingBox
        let rx = windowBounds.minX + box.minX * windowBounds.width
        let ry = windowBounds.minY + (1.0 - box.maxY) * windowBounds.height
        let rw = max(8.0, box.width * windowBounds.width)
        let rh = max(8.0, box.height * windowBounds.height)
        let screenRect = CGRect(x: rx, y: ry, width: rw, height: rh)

        let label = String(text.prefix(80))
        let ident = ElementTable.identity(role: "OCRText", label: label, roleDesc: "ocr", x: Int(rx), y: Int(ry))
        let id = table.idForOcr(identity: ident, rect: screenRect)
        out.append(Element(
            id: id,
            role: "OCRText",
            subrole: nil,
            label: label,
            roleDesc: "ocr",
            value: nil,
            x: Int(rx), y: Int(ry), w: Int(rw), h: Int(rh),
            actionable: true,
            actions: ["click"],
            enabled: true,
            focused: false
        ))
    }
    return out
}

/**
 * 在截图上直接绘制确定性排序的 Set-of-Marks (SoM) 彩色边框、可选坐标网格 (grid: true)
 * 以及上次点击红圈十字准星回执 (lastClickX/Y) — 专为 DeepSeek V4.1 Flash 等模型视觉自纠偏设计。
 */
func drawSetOfMarks(
    on image: CGImage,
    elements: [Element],
    windowBounds: CGRect,
    maxMarks: Int = 80,
    drawBoxes: Bool = true,
    drawGrid: Bool = false,
    lastClick: CGPoint? = nil
) -> CGImage? {
    let w = image.width
    let h = image.height
    guard w > 0, h > 0, windowBounds.width > 1, windowBounds.height > 1 else { return nil }
    let scaleX = CGFloat(w) / windowBounds.width
    let scaleY = CGFloat(h) / windowBounds.height

    let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: w,
        pixelsHigh: h,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    )
    guard let rep, let gctx = NSGraphicsContext(bitmapImageRep: rep) else { return nil }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = gctx
    let ctx = gctx.cgContext

    // 先画底图 (NSGraphicsContext 坐标系原点在左下)
    ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))

    // CU-087: 轻量坐标参考网格 (10 等分虚线 + 边缘像素标尺，专治 Flash 模型纯看图点歪)
    if drawGrid {
        ctx.saveGState()
        ctx.setStrokeColor(NSColor(calibratedRed: 0.15, green: 0.55, blue: 0.95, alpha: 0.28).cgColor)
        ctx.setLineWidth(1.0)
        ctx.setLineDash(phase: 0, lengths: [4, 4])
        let gridFont = NSFont.monospacedSystemFont(ofSize: max(9, min(12, 10 * scaleX)), weight: .medium)
        let gridAttrs: [NSAttributedString.Key: Any] = [
            .font: gridFont,
            .foregroundColor: NSColor(calibratedRed: 0.08, green: 0.32, blue: 0.78, alpha: 0.85),
            .backgroundColor: NSColor(calibratedWhite: 1.0, alpha: 0.65),
        ]
        for i in 1..<10 {
            let fx = CGFloat(i) / 10.0
            let gx = CGFloat(w) * fx
            ctx.move(to: CGPoint(x: gx, y: 0))
            ctx.addLine(to: CGPoint(x: gx, y: CGFloat(h)))
            let gy = CGFloat(h) * (1.0 - fx)
            ctx.move(to: CGPoint(x: 0, y: gy))
            ctx.addLine(to: CGPoint(x: CGFloat(w), y: gy))
            NSString(string: "\(Int(gx))").draw(at: CGPoint(x: gx + 2, y: CGFloat(h) - 16 * scaleY), withAttributes: gridAttrs)
            NSString(string: "\(Int(CGFloat(h) * fx))").draw(at: CGPoint(x: 3, y: gy + 2), withAttributes: gridAttrs)
        }
        ctx.strokePath()
        ctx.restoreGState()
    }

    let font = NSFont.monospacedSystemFont(ofSize: max(11, min(15, 11 * scaleX)), weight: .bold)
    let textAttrs: [NSAttributedString.Key: Any] = [
        .font: font,
        .foregroundColor: NSColor.white,
    ]

    // CU-084: 按阅读顺序 (行带 y/24, 列 x) 确定性排序，彻底修复 Swift Dictionary 无序随机截断
    if drawBoxes {
        let sorted = elements
            .filter { $0.actionable }
            .sorted { a, b in
                let rowA = a.y / 24
                let rowB = b.y / 24
                return rowA != rowB ? rowA < rowB : a.x < b.x
            }
        var drawn = 0
        for el in sorted {
            if drawn >= maxMarks { break }
            let localX = (CGFloat(el.x) - windowBounds.minX) * scaleX
            let localYTop = (CGFloat(el.y) - windowBounds.minY) * scaleY
            let bw = CGFloat(el.w) * scaleX
            let bh = CGFloat(el.h) * scaleY
            if bw < 4 || bh < 4 { continue }
            let rect = CGRect(x: localX, y: CGFloat(h) - localYTop - bh, width: bw, height: bh)
            if rect.maxX < 0 || rect.minX > CGFloat(w) || rect.maxY < 0 || rect.minY > CGFloat(h) { continue }

            let color: NSColor = el.role == "OCRText"
                ? NSColor(calibratedRed: 0.08, green: 0.62, blue: 0.92, alpha: 0.92)
                : NSColor(calibratedRed: 0.92, green: 0.34, blue: 0.05, alpha: 0.92)

            color.setStroke()
            let path = NSBezierPath(roundedRect: rect, xRadius: 3, yRadius: 3)
            path.lineWidth = max(1.5, 1.2 * scaleX)
            path.stroke()

            let badgeText = NSString(string: "\(el.id)")
            let textSize = badgeText.size(withAttributes: textAttrs)
            let padX: CGFloat = 4 * scaleX
            let padY: CGFloat = 1.5 * scaleY
            let bx = max(0, min(CGFloat(w) - textSize.width - padX * 2, rect.minX))
            let by = min(CGFloat(h) - textSize.height - padY * 2, rect.maxY)
            let badgeRect = CGRect(x: bx, y: by, width: textSize.width + padX * 2, height: textSize.height + padY * 2)
            color.setFill()
            NSBezierPath(roundedRect: badgeRect, xRadius: 3, yRadius: 3).fill()
            badgeText.draw(at: CGPoint(x: bx + padX, y: by + padY), withAttributes: textAttrs)
            drawn += 1
        }
    }

    // CU-086: 上次点击落点红圈十字准星回执 (normalized 0..1)
    if let pt = lastClick {
        let cx = max(0, min(CGFloat(w), pt.x * CGFloat(w)))
        let cy = CGFloat(h) - max(0, min(CGFloat(h), pt.y * CGFloat(h)))
        let r: CGFloat = max(10, 12 * scaleX)
        ctx.saveGState()
        ctx.setStrokeColor(NSColor(calibratedRed: 0.95, green: 0.14, blue: 0.14, alpha: 0.95).cgColor)
        ctx.setLineWidth(max(2.0, 2.0 * scaleX))
        ctx.strokeEllipse(in: CGRect(x: cx - r, y: cy - r, width: r * 2, height: r * 2))
        ctx.move(to: CGPoint(x: cx - r * 1.4, y: cy))
        ctx.addLine(to: CGPoint(x: cx + r * 1.4, y: cy))
        ctx.move(to: CGPoint(x: cx, y: cy - r * 1.4))
        ctx.addLine(to: CGPoint(x: cx, y: cy + r * 1.4))
        ctx.strokePath()
        ctx.restoreGState()
    }

    NSGraphicsContext.restoreGraphicsState()
    return rep.cgImage
}
