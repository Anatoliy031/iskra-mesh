package org.iskra.direct;

import java.util.Arrays;

/** Plain JVM checks. Compile with BleLink.java and android.jar on the class path. */
public final class BleFramesTest {
    private static void check(boolean value) {
        if (!value) throw new AssertionError();
    }

    private static String fill(int count) {
        char[] chars = new char[count];
        Arrays.fill(chars, 'x');
        return new String(chars);
    }

    public static void main(String[] args) {
        BleLink.Frames tx = new BleLink.Frames();
        BleLink.Frames rx = new BleLink.Frames();
        check(tx.offer("A"));
        check(Arrays.equals(tx.next(23), new byte[] {(byte) 0xc0, 65}));
        check(!tx.offer(""));
        check(!tx.offer(fill(4097)));
        check(!tx.offer(fill(4095) + "ж"));
        check(tx.offer(fill(19) + "!"));
        check(tx.next(23)[0] == (byte) 0x80);
        check(tx.next(23)[0] == (byte) 0x41);
        for (int mtu : new int[] {23, 64, 185, 247, 517}) {
            for (String message : new String[] {"А", fill(4096), fill(18) + "📬 Привет!", fill(4092) + "🌐"}) {
                check(tx.offer(message));
                byte[] chunk;
                String decoded = null;
                int index = 0;
                while ((chunk = tx.next(mtu)) != null) {
                    check(decoded == null);
                    check(chunk.length <= mtu - 3 && chunk.length <= 509);
                    check((chunk[0] & 63) == index++ % 64);
                    decoded = rx.accept(chunk);
                }
                check(message.equals(decoded));
            }
        }
        check(rx.accept(new byte[] {(byte) 0x80, 65}) == null);
        check(rx.accept(new byte[] {0x42, 66}) == null); // missing fragment
        check(rx.accept(new byte[] {0x41, 66}) == null); // orphan
        check(rx.accept(new byte[] {(byte) 0xc0, (byte) 0xff}) == null); // malformed UTF-8
        check("OK".equals(rx.accept(new byte[] {(byte) 0xc0, 79, 75})));
        for (int count = 0; count < 8; count++) check(tx.offer(fill(4096)));
        check(!tx.offer("overflow"));
        System.out.println("BLE framing OK");
    }
}
