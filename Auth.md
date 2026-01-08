{
  "issuer": "https://sysports.de",
  "authorization_endpoint": "https://sysports.de/api/oauth/authorize",
  "token_endpoint": "https://sysports.de/api/oauth/token",
  "userinfo_endpoint": "https://sysports.de/api/oauth/userinfo",
  "jwks_uri": "https://sysports.de/api/auth/jwks",
  "response_types_supported": [
    "code"
  ],
  "subject_types_supported": [
    "public"
  ],
  "id_token_signing_alg_values_supported": [
    "RS256"
  ],
  "scopes_supported": [
    "openid",
    "profile",
    "email"
  ],
  "token_endpoint_auth_methods_supported": [
    "client_secret_basic"
  ],
  "claims_supported": [
    "sub",
    "iss",
    "aud",
    "exp",
    "iat",
    "name",
    "email"
  ]
}
