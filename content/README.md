# Tutorial content

This directory holds tutorials that live on disk. It is not tracked in git.

The guide to writing a tutorial — in the browser or here — is
[docs/WRITING-TUTORIALS.md](../docs/WRITING-TUTORIALS.md).

Read [docs/SECURE-TUTORIALS.md](../docs/SECURE-TUTORIALS.md) before you write a
compose file.

A tutorial on disk looks like this:

```
content/
  my-tutorial/
    config.yml
    container/
      docker-compose.yml
    tutorial/
      1.md
      2.md
```

Run `demoer import-content` to copy these tutorials into the database, so that
you can edit them in the browser.
