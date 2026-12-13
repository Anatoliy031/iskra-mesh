package org.iskra.direct;

import java.nio.charset.StandardCharsets;
import java.util.Base64;
import java.util.Random;

/** Verify the overwrite gate without accessing NFC hardware. */
public final class NfcTagsTest {
    private static String packet(int length) {
        byte[] binary = new byte[length];
        new Random(length).nextBytes(binary);
        return "IM1." + Base64.getUrlEncoder().withoutPadding().encodeToString(binary);
    }

    private static void check(boolean value) {
        if (!value) throw new AssertionError();
    }

    public static void main(String[] args) {
        byte[] none = new byte[0], text = {'T'};
        check("".equals(NfcTags.classify(1, 0, none, none, none)));
        for (int length : new int[] {34, 49, 512, 513}) {
            String wire = packet(length);
            byte[] content = ("\u0002en" + wire).getBytes(StandardCharsets.US_ASCII);
            check(wire.equals(NfcTags.classify(1, 1, none, text, content)));
            check(NfcTags.classify(2, 1, none, text, content) == null); // Additional record.
            check(NfcTags.classify(1, 1, new byte[]{1}, text, content) == null); // Has ID.
            check(NfcTags.classify(1, 1, none, new byte[]{'U'}, content) == null); // URI.
            check(NfcTags.classify(1, 2, none, text, content) == null); // MIME.
            check(NfcTags.classify(1, 0, none, none, content) == null); // Not truly empty.
            content[0] = (byte) 0x82;
            check(NfcTags.classify(1, 1, none, text, content) == null); // Unexpected UTF-16.
        }
        check(NfcTags.classify(1, 1, none, text, new byte[]{2, 'e'}) == null);
        check(NfcTags.classify(1, 1, none, text, "\u0002enhello".getBytes(StandardCharsets.UTF_8)) == null);
        check(!NfcTags.valid(packet(33)));
        check(!NfcTags.valid(packet(514)));
        check(!NfcTags.valid(packet(35) + "="));
        check(!NfcTags.valid(packet(35).replace("IM1.", "VK1.")));
        System.out.println("NFC tag validation OK");
    }
}
