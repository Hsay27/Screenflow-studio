import AVFoundation
import AppKit
// frames <movie> <outdir> <ms,ms,...> [width]
let a = CommandLine.arguments
let asset = AVURLAsset(url: URL(fileURLWithPath: a[1]))
let gen = AVAssetImageGenerator(asset: asset)
gen.requestedTimeToleranceBefore = .zero; gen.requestedTimeToleranceAfter = .zero
let w = a.count > 4 ? Double(a[4])! : 960
gen.maximumSize = CGSize(width: w, height: w)
for s in a[3].split(separator: ",") {
  let ms = Double(s)!
  do {
    let img = try gen.copyCGImage(at: CMTime(value: Int64(ms), timescale: 1000), actualTime: nil)
    let rep = NSBitmapImageRep(cgImage: img)
    try rep.representation(using: .jpeg, properties: [.compressionFactor: 0.7])!.write(to: URL(fileURLWithPath: "\(a[2])/f\(Int(ms)).jpg"))
  } catch { print("fail \(ms): \(error)") }
}
