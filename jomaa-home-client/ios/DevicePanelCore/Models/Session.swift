import Foundation

/// The hub's session token. It lasts until sign-out, its expiry, or a hub
/// password change; the password itself is never stored.
public struct Session: Codable, Equatable, Sendable {
    public let token: String

    public init(token: String) {
        self.token = token
    }
}

struct SignInRequest: Encodable, Sendable {
    let password: String
}

struct SignInResponse: Decodable, Sendable {
    let token: String
}
