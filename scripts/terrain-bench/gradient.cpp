// A 256 x 256 Terrarium tile decoded to metres. Output squared central differences.
extern "C" void gradient(const float* h, float* output) {
    for (int y = 1; y < 255; ++y) {
        for (int x = 1; x < 255; ++x) {
            const int i = 256*y + x;
            float dx = h[i+1] - h[i-1], dy = h[i+256] - h[i-256];
            output[i] = dx*dx + dy*dy;
        }
    }
}
