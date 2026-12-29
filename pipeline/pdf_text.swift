// pdf_text.swift — Extract text from a PDF using Apple PDFKit.
//
// Usage:
//   pdf_text <input.pdf> <output.txt> [--pages START-END]
//
// - Extracts the full document by default.
// - --pages START-END restricts extraction to 1-based inclusive page range.
// - Each page is written with a delimiter line:  --- PAGE N ---
//
// Compile once and reuse (fast for multi-hundred-page FAA handbooks):
//   swiftc -O pipeline/pdf_text.swift -o data/raw/pdf_text
//
import Foundation
import PDFKit

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data(("error: " + message + "\n").utf8))
    exit(1)
}

// --- Argument parsing -------------------------------------------------------
let arguments = Array(CommandLine.arguments.dropFirst())
guard let inputPath = arguments.first else {
    fail("usage: pdf_text <input.pdf> <output.txt> [--pages START-END]")
}

var outputPath: String?
var pageRange: (start: Int, end: Int)?

var index = 1
while index < arguments.count {
    let argument = arguments[index]
    switch argument {
    case "--pages":
        guard index + 1 < arguments.count else { fail("--pages requires a START-END value") }
        let spec = arguments[index + 1]
        let parts = spec.split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false)
        guard parts.count == 2,
              let start = Int(parts[0]),
              let end = Int(parts[1]),
              start > 0, end >= start else {
            fail("invalid --pages value: \(spec) (expected START-END, e.g. 10-25)")
        }
        pageRange = (start, end)
        index += 2
    default:
        if outputPath == nil {
            outputPath = argument
            index += 1
        } else {
            fail("unexpected argument: \(argument)")
        }
    }
}

guard let output = outputPath else {
    fail("missing <output.txt>")
}

// --- Open PDF ---------------------------------------------------------------
let inputURL = URL(fileURLWithPath: inputPath)
guard FileManager.default.fileExists(atPath: inputURL.path) else {
    fail("input file not found: \(inputPath)")
}
guard let document = PDFDocument(url: inputURL) else {
    fail("could not open PDF: \(inputPath)")
}

let pageCount = document.pageCount
guard pageCount > 0 else {
    fail("PDF has no pages: \(inputPath)")
}

var firstPage = 1
var lastPage = pageCount
if let range = pageRange {
    firstPage = range.start
    lastPage = min(range.end, pageCount)
    if firstPage > pageCount {
        fail("--pages start (\(firstPage)) beyond document length (\(pageCount))")
    }
}

// --- Extract -----------------------------------------------------------------
var textOut = ""
textOut.reserveCapacity(pageCount * 4096)

for pageNumber in firstPage...lastPage {
    guard let page = document.page(at: pageNumber - 1) else {
        fail("failed to read page \(pageNumber)")
    }
    let text = page.string ?? ""
    textOut += "--- PAGE \(pageNumber) ---\n"
    textOut += text
    if !text.hasSuffix("\n") { textOut += "\n" }
}

do {
    try textOut.write(toFile: output, atomically: true, encoding: .utf8)
} catch {
    fail("could not write \(output): \(error.localizedDescription)")
}

print("extracted pages \(firstPage)-\(lastPage) of \(pageCount) -> \(output)")