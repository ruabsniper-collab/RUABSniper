# Supabase database trust anchor

`prod-ca-2021.crt` is Supabase's public root CA, not a private certificate or key. It is included so the persistent session-pooler connection can verify both certificate chain and hostname without disabling verification or changing system-wide trust.

Source: https://supabase-downloads.s3-ap-southeast-1.amazonaws.com/prod/ssl/prod-ca-2021.crt

This exact URL is the `ssl:certificate_url` template (with `env=prod`) in the official dashboard's [custom-content.json](https://github.com/supabase/supabase/blob/master/apps/studio/hooks/custom-content/custom-content.json), used by [SSLConfiguration.tsx](https://github.com/supabase/supabase/blob/master/apps/studio/components/interfaces/Settings/Database/SSLConfiguration.tsx).

Downloaded December 11, 2026 over verified HTTPS. SHA-256 certificate fingerprint:

```
80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA
```

Subject/issuer: Supabase Root 2021 CA, Supabase Inc. Valid through April 26, 2031. The application checks the fingerprint before use; a future CA rotation requires reviewing and updating both the certificate and its pin. Do not fetch replacement trust material from the database connection itself.
