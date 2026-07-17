import AppKit
import Foundation
import Vision

struct Token: Codable {
    let text: String
    let confidence: Float
    let x: Double
    let y: Double
    let width: Double
    let height: Double
}

guard CommandLine.arguments.count == 2 else {
    FileHandle.standardError.write(Data("image path is required\n".utf8))
    exit(2)
}
let path = CommandLine.arguments[1]
guard let image = NSImage(contentsOfFile: path) else {
    FileHandle.standardError.write(Data("unsupported or damaged image\n".utf8))
    exit(3)
}
var rect = NSRect(origin: .zero, size: image.size)
guard let cgImage = image.cgImage(forProposedRect: &rect, context: nil, hints: nil) else {
    FileHandle.standardError.write(Data("cannot decode image\n".utf8))
    exit(4)
}

let request = VNRecognizeTextRequest()
request.recognitionLevel = .accurate
request.recognitionLanguages = ["zh-Hans", "zh-Hant", "en-US"]
request.usesLanguageCorrection = true
request.minimumTextHeight = 0.008
let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
try handler.perform([request])
let observations = request.results ?? []
let tokens = observations.compactMap { observation -> Token? in
    guard let candidate = observation.topCandidates(1).first else { return nil }
    let box = observation.boundingBox
    return Token(text: candidate.string, confidence: candidate.confidence, x: box.minX, y: box.minY, width: box.width, height: box.height)
}.sorted { left, right in
    let rowDifference = abs((left.y + left.height / 2) - (right.y + right.height / 2))
    return rowDifference > 0.012 ? left.y > right.y : left.x < right.x
}
let encoder = JSONEncoder()
encoder.outputFormatting = [.withoutEscapingSlashes]
FileHandle.standardOutput.write(try encoder.encode(tokens))
