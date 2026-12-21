# Photo books

A self-hosted photo library for one person. Start a book before a trip and add photos as you go. The first photo becomes the cover and places the book on the shelf by year.

## Run locally

Use Node.js 24. No package installation or database setup is needed.

```sh
git clone https://github.com/josh-may/photo-books.git
cd photo-books
node server.mjs
```

Open http://localhost:3000 and choose New book. The shelf starts empty. Local mode listens on 127.0.0.1 without a password. Anyone who can access that port can view and delete books.

Add JPEG, PNG, WebP or AVIF files in batches under 100 MiB including form data. The browser checks the first photo's capture date, then its file modification date, then the current year.

## Storage

The server stores original files, including embedded metadata, and book details under `.data/`. Set `DATA_DIR` to use another directory. Back it up regularly. Deleting a book permanently removes its photos from that directory.

## Host behind HTTPS

Run the app on the same machine as an HTTPS reverse proxy. Forward requests to 127.0.0.1:3000, preserve the original Host header and allow uploads up to 100 MiB. Set PUBLIC_ORIGIN to your exact HTTPS origin without a trailing slash to enable the single shared password. Never proxy the password-free local mode.

Generate a credentials file in Bash or Zsh with a unique password.

```sh
umask 077
printf 'Password: '
read -rs password
printf '\n'
printf '%s' "$password" | node password.mjs > .auth.json
unset password
PUBLIC_ORIGIN=https://books.example.com node server.mjs
```

Keep the credentials file private. Set AUTH_FILE to load it from another path. Regenerate the file and restart to rotate the password and invalidate existing sessions. Sessions renew for one year on page visits.

## Tests and license

Run `node --test` to test storage with temporary data. The app uses the [MIT license](LICENSE). The bundled [exifr](vendor/exifr-LICENSE) library reads photo dates in the browser.
