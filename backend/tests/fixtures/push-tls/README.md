Local HTTPS test fixture only. This self-signed certificate and intentionally
public test private key are for localhost / 127.0.0.1, valid through 2040.
They must never be used by a deployment. Tests trust the certificate only in
their own explicitly constructed client; production uses the system trust store.
