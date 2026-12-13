# Искра · Проверенные файлы выпуска

[Основной репозиторий](https://github.com/Anatoliy031/iskra-mesh) · [Файлы 0.2](v0.2/) · [Условия использования](v0.2/LICENSE.md) · [Сторонние компоненты](v0.2/THIRD_PARTY_NOTICES.md)

Эта ветка содержит тестовые сборки и подписанные контрольные суммы. Для проверки скачайте папку `v0.2` целиком. Сверьте отпечаток открытого сертификата с известным ранее отпечатком издателя. В папке выпуска выполните команды для Linux с OpenSSL и GNU coreutils.

```sh
openssl x509 -in signer.pem -outform DER | sha256sum
openssl x509 -in signer.pem -pubkey -noout > signer-public.pem
openssl dgst -sha256 -verify signer-public.pem -signature SHA256SUMS.sig SHA256SUMS
sha256sum -c SHA256SUMS
```

Отпечаток SHA-256 сертификата Android для версии 0.2

```text
d5ea6d8437a25d16fc31413a8df9367cfecd7bc49cca542d21aaef452524af87
```

Ожидается результат `Verified OK` и совпадение всех контрольных сумм. Подпись манифеста можно также проверить по открытому ключу из самого APK. В Android SDK Build Tools выполните `apksigner verify --print-certs Iskra-0.2.apk`. Сверьте строку `Signer #1 certificate SHA-256 digest`.

Для проверки исходников разверните отдельно [снимок проекта v0.2](https://github.com/Anatoliy031/iskra-mesh/tree/v0.2) и из его корня выполните `sha256sum -c /путь/к/v0.2/SOURCE-SHA256SUMS`. Файл `SOURCE.txt` содержит точный идентификатор коммита. Документация ветки main может изменяться после выпуска.

Подпись связывает эти файлы с ключом сборки. Она не устанавливает личность автора, дату создания произведения или объём исключительных прав.

## Архив для сохранения

[Скачать архив выпуска 0.2](https://raw.githubusercontent.com/Anatoliy031/iskra-mesh/distribution/records/Iskra-0.2-records.zip) · [SHA-256 архива](records/Iskra-0.2-records.zip.sha256)

Внутри находятся исходный код тега v0.2, файлы выпуска, условия использования, публичные сведения о публикации на GitHub, контрольные суммы и подпись. Откройте `RECORD.txt`, чтобы сверить идентификаторы коммитов и проверить подпись. Закрытых ключей в архиве нет.
