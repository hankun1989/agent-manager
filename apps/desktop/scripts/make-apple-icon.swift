import AppKit
import CoreGraphics
import Foundation

guard CommandLine.arguments.count >= 3 else {
  fputs("Usage: swift make-apple-icon.swift <input> <output.png>\n", stderr)
  exit(1)
}

let inputPath = CommandLine.arguments[1]
let outputPath = CommandLine.arguments[2]

guard let nsImage = NSImage(contentsOfFile: inputPath),
      let cgImage = nsImage.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
  fputs("Failed to load input image: \(inputPath)\n", stderr)
  exit(1)
}

// Apple macOS HIG 标准 1024x1024 透明画布：824x824 图标本体居中 + 约 22.4% 连续超椭圆圆角 + 细腻原生投影
let canvasSize: CGFloat = 1024
let iconSize: CGFloat = 824
let inset: CGFloat = (canvasSize - iconSize) / 2.0 // 100pt
let cornerRadius: CGFloat = 186

let colorSpace = CGColorSpaceCreateDeviceRGB()
guard let ctx = CGContext(
  data: nil,
  width: Int(canvasSize),
  height: Int(canvasSize),
  bitsPerComponent: 8,
  bytesPerRow: 0,
  space: colorSpace,
  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
) else {
  fputs("Failed to create CGContext\n", stderr)
  exit(1)
}

ctx.interpolationQuality = .high
ctx.setAllowsAntialiasing(true)
ctx.setShouldAntialias(true)

// 创建标准平滑圆角路径（CoreGraphics 坐标系左下角为原点）
let iconRect = CGRect(x: inset, y: inset, width: iconSize, height: iconSize)
let roundedPath = CGPath(roundedRect: iconRect, cornerWidth: cornerRadius, cornerHeight: cornerRadius, transform: nil)

// 1. 先绘制苹果级柔和底座阴影
ctx.saveGState()
ctx.setShadow(offset: CGSize(width: 0, height: -14), blur: 28, color: CGColor(red: 0.08, green: 0.06, blue: 0.04, alpha: 0.28))
ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1))
ctx.addPath(roundedPath)
ctx.fillPath()
ctx.restoreGState()

// 2. 裁剪至圆角区域内，把小宇航员略微放大 6% 居中铺满让主体饱满有神
ctx.saveGState()
ctx.addPath(roundedPath)
ctx.clip()
let bleed: CGFloat = iconSize * 0.04
let drawRect = iconRect.insetBy(dx: -bleed, dy: -bleed)
ctx.draw(cgImage, in: drawRect)

// 3. 叠加一圈极细腻的苹果质感内边框高光，在深浅 Dock 上都通透立体
ctx.setStrokeColor(CGColor(red: 1, green: 1, blue: 1, alpha: 0.55))
ctx.setLineWidth(4)
ctx.addPath(CGPath(roundedRect: iconRect.insetBy(dx: 2, dy: 2), cornerWidth: cornerRadius - 2, cornerHeight: cornerRadius - 2, transform: nil))
ctx.strokePath()
ctx.restoreGState()

guard let finalCg = ctx.makeImage() else {
  fputs("Failed to render final CGImage\n", stderr)
  exit(1)
}

let rep = NSBitmapImageRep(cgImage: finalCg)
guard let pngData = rep.representation(using: .png, properties: [:]) else {
  fputs("Failed to encode PNG\n", stderr)
  exit(1)
}

do {
  try pngData.write(to: URL(fileURLWithPath: outputPath))
  print("✅ Rendered Apple HIG macOS icon -> \(outputPath)")
} catch {
  fputs("Write error: \(error)\n", stderr)
  exit(1)
}
