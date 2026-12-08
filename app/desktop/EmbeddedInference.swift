import Foundation

// One helper at a time, including while a cancelled run is being reaped.
final class EmbeddedInference: @unchecked Sendable {
    private static let queue = DispatchQueue(label: "io.github.xianquvon-eng.nlppro.inference", qos: .userInitiated)
    private static let byteLimit = 64 * 1024

    private enum Failure: Error {
        case excessiveData, processFailure, timeout
    }

    private let lock = NSLock()
    private var child: Process?
    private var stopReason: Error?

    func run(executable: URL, arguments: [String], input: Data, timeLimit: Duration) async throws -> Data {
        guard input.count <= Self.byteLimit else { throw Failure.excessiveData }
        let clock = ContinuousClock()
        let deadline = clock.now.advanced(by: timeLimit)
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                Self.queue.async {
                    let remaining = clock.now.duration(to: deadline)
                    guard remaining > .zero else {
                        continuation.resume(throwing: Failure.timeout)
                        return
                    }
                    let seconds = remaining.components
                    let interval = Double(seconds.seconds) + Double(seconds.attoseconds) / 1e18
                    let timeout = DispatchWorkItem { self.stop(Failure.timeout) }
                    DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + interval, execute: timeout)
                    defer { timeout.cancel() }
                    continuation.resume(with: Result { try self.execute(executable, arguments: arguments, input: input) })
                }
            }
        } onCancel: {
            self.stop(CancellationError())
        }
    }

    private func start(_ process: Process) throws {
        lock.lock()
        defer { lock.unlock() }
        if let stopReason { throw stopReason }
        try process.run()
        child = process
    }

    private func stop(_ reason: Error) {
        lock.lock()
        defer { lock.unlock() }
        if stopReason == nil { stopReason = reason }
        if let child, child.isRunning { kill(child.processIdentifier, SIGKILL) }
    }

    private func checkStopped() throws {
        lock.lock()
        defer { lock.unlock() }
        if let stopReason { throw stopReason }
    }

    private func execute(_ executable: URL, arguments: [String], input: Data) throws -> Data {
        let process = Process()
        let stdin = Pipe()
        let stdout = Pipe()
        process.executableURL = executable
        process.arguments = arguments
        process.environment = ["PATH": "/usr/bin:/bin"]
        process.standardInput = stdin
        process.standardOutput = stdout
        process.standardError = FileHandle.nullDevice

        // A stopped worker can close the pipe before the app finishes sending its input.
        guard fcntl(stdin.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1) != -1 else {
            throw Failure.processFailure
        }
        try start(process)
        defer {
            if process.isRunning { stop(Failure.processFailure) }
            process.waitUntilExit()
            lock.lock()
            child = nil
            lock.unlock()
        }

        do {
            try stdin.fileHandleForWriting.write(contentsOf: input)
            try stdin.fileHandleForWriting.close()
            var output = Data()
            while let chunk = try stdout.fileHandleForReading.read(upToCount: 8_192), !chunk.isEmpty {
                guard chunk.count <= Self.byteLimit - output.count else { throw Failure.excessiveData }
                output.append(chunk)
            }
            process.waitUntilExit()
            try checkStopped()
            guard process.terminationStatus == 0, !output.isEmpty else { throw Failure.processFailure }
            return output
        } catch {
            try checkStopped()
            throw error
        }
    }
}
