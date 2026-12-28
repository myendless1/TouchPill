#import <AppKit/AppKit.h>
#import <Carbon/Carbon.h>

// Assistive Control is a character palette. Selecting it leaves the text input
// source (including Doubao) alone. Never toggle an already enabled keyboard off.
@interface TPSystemKeyboard : NSObject
+ (BOOL)showKeyboard;
@end

@implementation TPSystemKeyboard
+ (void)raiseKeyboard {
    NSArray *apps = [NSRunningApplication runningApplicationsWithBundleIdentifier:
                     @"com.apple.inputmethod.AssistiveControl"];
    for (NSRunningApplication *app in apps) {
        AXUIElementRef ax = AXUIElementCreateApplication(app.processIdentifier);
        AXUIElementSetMessagingTimeout(ax, 0.25);
        CFTypeRef windows = NULL;
        AXUIElementCopyAttributeValue(ax, kAXWindowsAttribute, &windows);
        CFRelease(ax);
        for (id entry in CFBridgingRelease(windows)) {
            AXUIElementRef window = (__bridge AXUIElementRef)entry;
            CFTypeRef size = NULL;
            CGSize s = CGSizeZero;
            if (AXUIElementCopyAttributeValue(window,kAXSizeAttribute,&size)!=kAXErrorSuccess) continue;
            if (CFGetTypeID(size)==AXValueGetTypeID())
                AXValueGetValue(size,kAXValueCGSizeType,&s);
            CFRelease(size);
            if (s.width>=240 && s.height>=110) {
                AXUIElementPerformAction(window,kAXRaiseAction);
                return;
            }
            if (s.width>=45 && s.width<=160 && s.height>=40 && s.height<=140) {
                AXUIElementPerformAction(window,kAXPressAction);
            }
        }
    }
}
+ (BOOL)showKeyboard {
    NSDictionary *filter = @{(__bridge NSString *)kTISPropertyInputSourceID:
                             @"com.apple.inputmethod.AssistiveControl"};
    NSArray *sources = CFBridgingRelease(TISCreateInputSourceList((__bridge CFDictionaryRef)filter,true));
    if (!sources.count) return NO;
    TISInputSourceRef source = (__bridge TISInputSourceRef)sources.firstObject;
    if (TISGetInputSourceProperty(source,kTISPropertyInputSourceIsEnabled)!=kCFBooleanTrue &&
        TISEnableInputSource(source)!=noErr) return NO;
    if (TISSelectInputSource(source)!=noErr) return NO;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 450*NSEC_PER_MSEC),dispatch_get_main_queue(),^{
        [self raiseKeyboard];
    });
    return YES;
}
@end
