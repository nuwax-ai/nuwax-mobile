#import <CoreImage/CoreImage.h>
#import <Foundation/Foundation.h>

// Use macOS Core Image for both generation and independent PNG readback.
int main(int argc, const char **argv) {
    @autoreleasepool {
        if (argc != 3) return 1;
        NSString *url = [NSString stringWithUTF8String:argv[1]];
        NSURL *file = [NSURL fileURLWithPath:[NSString stringWithUTF8String:argv[2]]];
        CIFilter *qr = [CIFilter filterWithName:@"CIQRCodeGenerator"];
        [qr setValue:[url dataUsingEncoding:NSUTF8StringEncoding] forKey:@"inputMessage"];
        [qr setValue:@"Q" forKey:@"inputCorrectionLevel"];
        CIImage *code = qr.outputImage;
        CIImage *background = [[CIImage imageWithColor:CIColor.whiteColor]
            imageByCroppingToRect:CGRectInset(code.extent, -4, -4)];
        CIImage *image = [[code imageByCompositingOverImage:background]
            imageByApplyingTransform:CGAffineTransformMakeScale(12, 12)];
        CIContext *ctx = [CIContext contextWithOptions:@{kCIContextUseSoftwareRenderer: @YES}];
        CGColorSpaceRef rgb = CGColorSpaceCreateDeviceRGB();
        BOOL saved = [ctx writePNGRepresentationOfImage:image toURL:file format:kCIFormatRGBA8
            colorSpace:rgb options:@{} error:NULL];
        CGColorSpaceRelease(rgb);
        if (!saved) return 1;
        CIDetector *reader = [CIDetector detectorOfType:CIDetectorTypeQRCode context:ctx options:nil];
        CIQRCodeFeature *scan = (CIQRCodeFeature *)[reader featuresInImage:[CIImage imageWithContentsOfURL:file]].firstObject;
        return [scan.messageString isEqualToString:url] ? 0 : 1;
    }
}
