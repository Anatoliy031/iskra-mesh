package org.iskra.direct;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;

public final class LanFramesTest {
    private static void invalid(byte[] wire) {
        try {
            new LanLink.Frames().next(new ByteArrayInputStream(wire));
            throw new AssertionError("Invalid frame accepted");
        } catch (IOException expected) {}
    }

    public static void main(String[] args) throws IOException {
        char[] fill = new char[2048];
        Arrays.fill(fill, 'я');
        String max = new String(fill);
        String[] data = { "Привет 🌊", max, "OK" };
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        for (String line : data) out.write(LanLink.Frames.encode(line));
        out.write("truncated".getBytes(StandardCharsets.UTF_8));
        ByteArrayInputStream stream = new ByteArrayInputStream(out.toByteArray());
        LanLink.Frames frames = new LanLink.Frames();
        for (String line : data)
            if (!line.equals(frames.next(stream))) throw new AssertionError("Wrong message");
        if (frames.next(stream) != null) throw new AssertionError("Truncated message delivered");
        for (String bad : new String[] { "", "a\rb", "a\nb", max + "!" })
            if (LanLink.Frames.encode(bad) != null) throw new AssertionError("Invalid frame sent");
        invalid(new byte[]{10});
        invalid(new byte[]{42, 13, 10});
        invalid(new byte[]{(byte) 0xf0, 10});
        invalid((max + "!\n").getBytes(StandardCharsets.UTF_8));
        System.out.println("LAN framing OK");
    }
}
